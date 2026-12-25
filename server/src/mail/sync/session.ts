/**
 * Synchro d'un compte (ARCHITECTURE §5). Deux connexions au plus :
 *  - `main` : lecture seule ; boucle de synchro, puis IDLE sur la réception ;
 *  - `ops`  : ouverte à la demande pour les actions, corps et dépôts, fermée après un temps sans usage.
 * Toute erreur est rattrapée par la boucle, qui se reconnecte avec une attente progressive.
 */
import type { ImapFlow } from 'imapflow';
import type { FolderRole, Id } from '@courrier/shared';
import type { AppContext } from '../../context';
import { prep } from '../../db/index';
import type { FolderRow, MessageRow } from '../../db/rows';
import { ApiError, upstream } from '../../errors';
import { chunk, compactUids, errorMessage, newId, sleep, toIso, withTimeout } from '../../util';
import { classifyError, closeImap, createImapClient } from '../connect';
import { assignRoles, CREATED_FOLDER_NAMES, DEFAULT_SYNCED_ROLES, type RemoteFolder } from '../roles';
import { folderByRole, type FlagUpdate, type IngestContext, type NewMessage } from '../pipeline';
import { findByMessageId } from '../safe-imap';
import { excerptBytes, fetchEnvelopes, fetchExcerpts, fetchPlainly, searchUids, textTargetOf, withExcerpts } from './fetch';

const DAY_MS = 86_400_000;
const FOLDER_ORDER: Record<FolderRole, number> = { inbox: 0, sent: 1, drafts: 2, archive: 3, other: 4, all: 5, spam: 6, trash: 7 };
const PREVIEW_BATCH = 40;
const OPS_PROBE_AFTER_MS = 30_000;

export interface MailboxOptions {
  readOnly?: boolean;
  /** Connexion séparée, pour un transfert long qui ne doit pas bloquer les autres actions. */
  dedicated?: boolean;
  /** UIDVALIDITY sous lequel les UID visés ont été lus ; par défaut celui du dossier au moment de l'appel. */
  uidValidity?: string | null;
}

export class AccountSession {
  progress: { done: number; total: number; folder?: string } | undefined;
  /** Messages dont une action attend la réponse du serveur : la synchro n'y touche pas. */
  readonly pending = new Set<Id>();

  private main: ImapFlow | null = null;
  private ops: ImapFlow | null = null;
  private opsQueue: Promise<unknown> = Promise.resolve();
  private opsLastUsed = 0;
  private opsTimer: NodeJS.Timeout | undefined;
  private stopped = false;
  private wantFull = true;
  private wantInbox = false;
  private wakeUp: (() => void) | null = null;
  private done: Promise<void> = Promise.resolve();
  private roundWaiters: Array<() => void> = [];
  private excerptQuota = { day: 0, used: 0 };

  constructor(
    private readonly ctx: AppContext,
    readonly accountId: Id,
  ) {}

  // ───────────── Cycle de vie ─────────────

  start(): void {
    this.done = this.loop().catch((err: unknown) => {
      this.ctx.log.error({ accountId: this.accountId, err: errorMessage(err) }, 'boucle de synchro interrompue');
    });
  }

  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    this.wake();
    clearTimeout(this.opsTimer);
    await Promise.all([closeImap(this.main), closeImap(this.ops)]);
    await withTimeout(this.done, 5000).catch(() => {});
    for (const resolve of this.roundWaiters.splice(0)) resolve();
  }

  /** Demande une passe complète dès que possible. */
  request(): void {
    this.wantFull = true;
    this.wake();
  }

  requestInbox(): void {
    this.wantInbox = true;
    this.wake();
  }

  /** Demande une passe complète et attend sa fin. */
  nextRound(): Promise<void> {
    return new Promise((resolve) => {
      this.roundWaiters.push(resolve);
      this.request();
    });
  }

  private wake(): void {
    this.wakeUp?.();
  }

  private get log() {
    return this.ctx.log;
  }

  private async loop(): Promise<void> {
    const { reconnectBaseMs, reconnectMaxMs } = this.ctx.config.tuning;
    let failures = 0;
    while (!this.stopped) {
      const startedAt = Date.now();
      let connected = false;
      try {
        const client = await this.connectMain();
        connected = true;
        this.wantFull = true;
        while (!this.stopped) {
          const full = this.wantFull;
          this.wantFull = this.wantInbox = false;
          await this.round(client, full);
          failures = 0;
          await this.fetchPreviews(client);
          await this.waitForWork(client);
        }
      } catch (err) {
        if (this.stopped) break;
        const account = this.ctx.accounts.find(this.accountId);
        if (!account) break;
        this.progress = undefined;
        const known = classifyError(err, this.ctx.accounts.imapEndpoint(account));
        this.log.warn({ accountId: this.accountId, code: known.code, err: errorMessage(err) }, 'synchro interrompue');
        failures++;
        const authFailed = known.code === 'auth';
        // Une connexion établie qui se coupe est banale : on ne change l'état que si la reconnexion échoue.
        if (!connected || known.code === 'unknown') {
          this.ctx.accounts.setStatus(this.accountId, {
            state: authFailed ? 'auth-error' : known.code === 'unknown' ? 'error' : 'offline',
            error: known.message,
          });
        }
        let delay = Math.min(reconnectMaxMs, reconnectBaseMs * 2 ** Math.min(10, failures - 1));
        if (connected && Date.now() - startedAt > 60_000) delay = Math.min(delay, 1000);
        // Mot de passe refusé : insister ferait bloquer le compte par le fournisseur.
        if (authFailed) delay = Math.max(delay, reconnectMaxMs);
        await this.pause(delay);
      } finally {
        const client = this.main;
        this.main = null;
        await closeImap(client);
      }
    }
  }

  /** Attente interruptible par `wake`. */
  private pause(ms: number): Promise<void> {
    return new Promise((resolve) => {
      if (this.stopped) return resolve();
      const finish = (): void => {
        clearTimeout(timer);
        this.wakeUp = null;
        resolve();
      };
      const timer = setTimeout(finish, ms);
      this.wakeUp = finish;
    });
  }

  private newClient(): ImapFlow {
    const account = this.ctx.accounts.row(this.accountId);
    return createImapClient(this.ctx.accounts.imapEndpoint(account), this.ctx.accounts.credentials(account), {
      timeoutMs: this.ctx.config.tuning.connectTimeoutMs,
    });
  }

  private async connectMain(): Promise<ImapFlow> {
    const client = this.newClient();
    this.main = client;
    await withTimeout(client.connect(), this.ctx.config.tuning.connectTimeoutMs + 5000);
    const onInboxEvent = (e: { path: string }): void => {
      if (e.path.toUpperCase() === 'INBOX') this.requestInbox();
    };
    client.on('exists', onInboxEvent);
    client.on('expunge', onInboxEvent);
    client.on('flags', onInboxEvent);
    client.on('close', () => this.wake());
    return client;
  }

  /** IDLE sur la réception jusqu'à un événement, une demande ou l'heure de la relève. */
  private async waitForWork(client: ImapFlow): Promise<void> {
    const hasWork = (): boolean => this.stopped || this.wantFull || this.wantInbox || !client.usable;
    if (!hasWork()) {
      if (client.mailbox === false || !client.mailbox || client.mailbox.path.toUpperCase() !== 'INBOX') {
        await client.mailboxOpen('INBOX', { readOnly: true });
        // Un courrier arrivé entre la passe et cette ouverture : le compteur l'aura montré.
        const inbox = folderByRole(this.ctx, this.accountId, 'inbox');
        const mb = client.mailbox;
        if (inbox && mb && (mb.exists !== inbox.total || (inbox.uid_next !== null && mb.uidNext > inbox.uid_next))) this.wantInbox = true;
      }
      if (!hasWork()) {
        client.idle().catch(() => {});
        const pollMs = Math.max(1, this.ctx.settings.get().sync.pollMinutes) * 60_000;
        const before = Date.now();
        await this.pause(pollMs);
        if (Date.now() - before >= pollMs - 50) this.wantFull = true;
      }
    }
    if (this.stopped) return;
    if (!client.usable) throw Object.assign(new Error('Connexion fermée par le serveur.'), { code: 'NoConnection' });
    // Les événements arrivent par rafales.
    if (!this.wantFull) await sleep(this.ctx.config.tuning.wakeDebounceMs);
  }

  // ───────────── Passe de synchro ─────────────

  private checkRunning(client: ImapFlow): void {
    if (this.stopped || !client.usable) throw Object.assign(new Error('Connexion fermée.'), { code: 'NoConnection' });
  }

  private folders(): FolderRow[] {
    return (prep(this.ctx.db, 'SELECT * FROM folders WHERE account_id = ?').all(this.accountId) as FolderRow[]).sort(
      (a, b) => FOLDER_ORDER[a.role] - FOLDER_ORDER[b.role] || a.path.localeCompare(b.path),
    );
  }

  private async round(client: ImapFlow, full: boolean): Promise<void> {
    const account = this.ctx.accounts.row(this.accountId);
    const initial = !account.initial_sync_done;
    if (full) {
      this.ctx.accounts.setStatus(this.accountId, { state: 'syncing' });
      await this.refreshFolders(client);
    }
    /** Messages absents de leur dossier : supprimés, ou déplacés ailleurs (identifiant → Message-ID). */
    const vanished = new Map<Id, string>();
    const enabled = this.folders().filter((f) => f.sync_enabled);
    const inbox = enabled.filter((f) => f.role === 'inbox');
    for (const f of full ? enabled : inbox) await this.syncFolder(client, f, initial, vanished);
    if (!full && vanished.size > 0) {
      // Un message a quitté la réception : on regarde où il est allé avant de l'oublier.
      for (const f of enabled) if (f.role !== 'inbox') await this.syncFolder(client, f, initial, vanished);
    }
    if (vanished.size > 0) await this.findInGmailArchive(client, vanished);
    this.forgetVanished(vanished);
    if (full) {
      await this.reconcileUnsynced(client);
      this.ctx.drafts.flushDirty(this.accountId);
    }

    this.progress = undefined;
    this.ctx.accounts.setStatus(this.accountId, { state: 'idle', error: null, lastSyncAt: toIso(this.ctx.now()), initialSyncDone: true });
    if (initial) this.ctx.overview.schedule();
    // `wantFull` à nouveau vrai : une autre passe complète a été demandée depuis le début de celle-ci.
    if (full && !this.wantFull) for (const resolve of this.roundWaiters.splice(0)) resolve();
  }

  private async refreshFolders(client: ImapFlow): Promise<void> {
    const listed = await client.list();
    this.checkRunning(client);
    if (listed.length === 0) return;
    const { db } = this.ctx;
    const remote: RemoteFolder[] = listed.map((l) => ({
      path: l.path,
      name: l.name || l.path,
      ...(l.specialUse ? { specialUse: l.specialUse } : {}),
      ...(l.specialUseSource ? { specialUseSource: l.specialUseSource } : {}),
      selectable: !l.flags?.has('\\Noselect') && !l.flags?.has('\\NonExistent'),
    }));
    const selectable = remote.filter((f) => f.selectable);
    const known = new Map(this.folders().map((f) => [f.path, f]));
    const lockedRoles = new Set([...known.values()].filter((f) => f.role_locked).map((f) => f.role));
    const roles = assignRoles(selectable);
    db.transaction(() => {
      for (const f of selectable) {
        let role = roles.get(f.path) ?? 'other';
        const row = known.get(f.path);
        if (role !== 'other' && lockedRoles.has(role)) role = row?.role_locked ? row.role : 'other';
        if (!row) {
          prep(db, 'INSERT INTO folders (id, account_id, path, name, role, sync_enabled) VALUES (?, ?, ?, ?, ?, ?)').run(
            newId(), this.accountId, f.path, f.path.toUpperCase() === 'INBOX' ? 'Boîte de réception' : f.name, role, +DEFAULT_SYNCED_ROLES.has(role),
          );
        } else if (!row.role_locked && row.role !== role && (row.role === 'other' || role !== 'other')) {
          prep(db, 'UPDATE folders SET role = ?, sync_enabled = MAX(sync_enabled, ?) WHERE id = ?').run(role, +DEFAULT_SYNCED_ROLES.has(role), row.id);
        }
      }
    })();
    const paths = new Set(selectable.map((f) => f.path));
    for (const [path, row] of known) {
      if (paths.has(path) || row.role === 'inbox') continue;
      this.ctx.pipeline.resetFolder(row.id, { keepLocalDrafts: true });
      prep(db, 'DELETE FROM folders WHERE id = ?').run(row.id);
    }
  }

  private async syncFolder(client: ImapFlow, folderRow: FolderRow, initialAccount: boolean, vanished: Map<Id, string>): Promise<void> {
    const { db, pipeline } = this.ctx;
    let folder = folderRow;
    let mailbox;
    try {
      // Toujours une nouvelle sélection : elle rafraîchit UIDNEXT, EXISTS et HIGHESTMODSEQ.
      mailbox = await client.mailboxOpen(folder.path, { readOnly: true });
    } catch (err) {
      this.checkRunning(client);
      if (folder.role === 'inbox') throw err;
      this.log.warn({ folder: folder.path, err: errorMessage(err) }, 'dossier illisible, ignoré');
      return;
    }
    const uidValidity = String(mailbox.uidValidity);
    if (folder.uid_validity !== null && folder.uid_validity !== uidValidity) {
      this.log.info({ folder: folder.path }, 'UIDVALIDITY changé : relecture complète du dossier');
      if (folder.role === 'drafts') pipeline.resetFolder(folder.id, { keepLocalDrafts: true });
      else pipeline.detachUids(folder.id);
      folder = this.ctx.accounts.folderRow(folder.id);
    }
    prep(db, 'UPDATE folders SET uid_validity = ?, total = ? WHERE id = ?').run(uidValidity, mailbox.exists, folder.id);

    const modseq = mailbox.highestModseq && !mailbox.noModseq && client.enabled.has('CONDSTORE') ? String(mailbox.highestModseq) : null;
    const wasKnown = folder.uid_next !== null;
    let skippedPending = false;

    if (wasKnown) {
      // Les disparitions d'abord : un message déplacé vers ce dossier sera reconnu à l'étape suivante.
      const present = await this.detectVanished(client, folder, mailbox.exists, vanished);
      skippedPending = await this.syncFlags(client, folder, modseq, present);
    }
    const nextUid = wasKnown ? await this.fetchNew(client, folder, mailbox, vanished) : await this.fetchInitial(client, folder, mailbox, initialAccount, vanished);

    prep(db, 'UPDATE folders SET uid_next = ?, highest_modseq = ?, last_sync_at = ? WHERE id = ?').run(
      nextUid,
      // Des messages en attente ont été sautés : on repartira de l'ancien repère pour ne rien manquer.
      skippedPending ? folder.highest_modseq : modseq,
      toIso(this.ctx.now()),
      folder.id,
    );
  }

  /** Du plus récent au plus ancien, sur la profondeur d'historique du compte ; reprend là où une passe interrompue s'est arrêtée. */
  private async fetchInitial(
    client: ImapFlow,
    folder: FolderRow,
    mailbox: { exists: number; uidNext: number },
    initialAccount: boolean,
    vanished: Map<Id, string>,
  ): Promise<number> {
    const { syncDays } = this.ctx.accounts.toAccount(this.ctx.accounts.row(this.accountId));
    let uids: number[] = [];
    if (mailbox.exists > 0) {
      uids = await searchUids(client, syncDays > 0 ? { since: new Date(this.ctx.now() - syncDays * DAY_MS), deleted: false } : { deleted: false });
    }
    const known = new Set((prep(this.ctx.db, 'SELECT uid FROM messages WHERE folder_id = ?').all(folder.id) as Array<{ uid: number }>).map((r) => r.uid));
    const missing = uids.filter((u) => !known.has(u)).sort((a, b) => b - a);
    const total = missing.length;
    let done = 0;
    const report = (): void => {
      this.progress = { done, total, folder: folder.name };
      this.ctx.accounts.publishStatus(this.accountId);
    };
    if (total > 0) report();
    for (const batch of chunk(missing, this.ctx.config.tuning.batchSize)) {
      this.checkRunning(client);
      this.ingest(await this.envelopes(client, folder, batch), { folder, initialSync: true, vanished });
      done += batch.length;
      report();
    }
    // UID provisoires restés sans correspondance après une relecture complète : ces messages ne sont plus là.
    // Dans « Envoyés », c'est un envoi dont la copie n'a pas pu être rangée : on le garde.
    if (folder.role !== 'sent' && folder.role !== 'drafts') {
      const lost = (prep(this.ctx.db, 'SELECT id FROM messages WHERE folder_id = ? AND uid < 0').all(folder.id) as Array<{ id: Id }>).map((r) => r.id);
      this.ctx.pipeline.remove(lost.filter((id) => !this.pending.has(id)), { silent: true });
    }
    if (total > 0 && !initialAccount) this.log.info({ folder: folder.path, total }, 'dossier synchronisé');
    return mailbox.uidNext || Math.max(0, ...uids) + 1;
  }

  private async fetchNew(
    client: ImapFlow,
    folder: FolderRow,
    mailbox: { exists: number; uidNext: number },
    vanished: Map<Id, string>,
  ): Promise<number> {
    const from = folder.uid_next ?? 1;
    if (mailbox.exists === 0 || (mailbox.uidNext && mailbox.uidNext <= from)) return Math.max(from, mailbox.uidNext || 0);
    // « n:* » renvoie toujours au moins le dernier message, même s'il est plus ancien.
    const uids = (await searchUids(client, { uid: `${from}:*`, deleted: false })).filter((u) => u >= from).sort((a, b) => a - b);
    for (const batch of chunk(uids, this.ctx.config.tuning.batchSize)) {
      this.checkRunning(client);
      const messages = await withExcerpts(client, await this.envelopes(client, folder, batch));
      this.ingest(messages, { folder, initialSync: false, vanished });
      // Repère avancé lot par lot : une coupure ne fait pas tout relire.
      prep(this.ctx.db, 'UPDATE folders SET uid_next = ? WHERE id = ?').run((batch[batch.length - 1] ?? from) + 1, folder.id);
    }
    return Math.max(from, mailbox.uidNext || 0, (uids[uids.length - 1] ?? 0) + 1);
  }

  /** Enveloppes d'un lot ; ce que le serveur ne sait pas décrire est relu plus simplement, pour n'oublier aucun courrier. */
  private async envelopes(client: ImapFlow, folder: FolderRow, uids: number[]): Promise<NewMessage[]> {
    const messages = await fetchEnvelopes(client, uids);
    if (messages.length === uids.length) return messages;
    this.checkRunning(client);
    const got = new Set(messages.map((m) => m.uid));
    for (const uid of uids) {
      if (got.has(uid)) continue;
      const plain = await fetchPlainly(client, uid);
      if (plain) messages.push(plain);
      this.log.warn({ folder: folder.path, uid, found: !!plain }, 'courrier mal formé, lu sans sa structure');
    }
    this.checkRunning(client);
    return messages;
  }

  /** Un message que la base refuse ne doit bloquer ni les autres, ni la synchro. */
  private ingest(messages: NewMessage[], ic: IngestContext): void {
    try {
      this.ctx.pipeline.ingest(messages, ic);
    } catch (err) {
      const code = String((err as { code?: unknown }).code ?? '');
      // Disque plein, base verrouillée… : rien à voir avec le contenu, on réessaiera.
      if (code.startsWith('SQLITE_') && !/^SQLITE_(?:CONSTRAINT|MISMATCH|TOOBIG|RANGE)/.test(code)) throw err;
      if (messages.length > 1) for (const m of messages) this.ingest([m], ic);
      else this.log.error({ folder: ic.folder.path, uid: messages[0]?.uid, err: errorMessage(err) }, 'message impossible à enregistrer, ignoré');
    }
  }

  private localRows(folderId: Id): Array<Pick<MessageRow, 'id' | 'uid' | 'message_id' | 'gm_msgid'>> {
    return prep(this.ctx.db, 'SELECT id, uid, message_id, gm_msgid FROM messages WHERE folder_id = ? AND uid > 0').all(folderId) as Array<
      Pick<MessageRow, 'id' | 'uid' | 'message_id' | 'gm_msgid'>
    >;
  }

  /** Compare les UID connus à ceux du serveur (marqué supprimé vaut absent). Renvoie les UID connus encore présents. */
  private async detectVanished(client: ImapFlow, folder: FolderRow, exists: number, vanished: Map<Id, string>): Promise<number[]> {
    const local = this.localRows(folder.id);
    if (local.length === 0) return [];
    let min = Infinity;
    for (const r of local) if (r.uid < min) min = r.uid;
    const server = new Set(exists > 0 ? await searchUids(client, { uid: `${min}:*`, deleted: false }) : []);
    const present: number[] = [];
    for (const r of local) {
      if (server.has(r.uid)) present.push(r.uid);
      else if (!this.pending.has(r.id)) vanished.set(r.id, r.message_id ?? '');
    }
    return present;
  }

  /** Relit les drapeaux : seulement ce qui a changé avec CONDSTORE, sinon toute la fenêtre connue. Vrai si des messages en attente ont été sautés. */
  private async syncFlags(client: ImapFlow, folder: FolderRow, modseq: string | null, present: number[]): Promise<boolean> {
    if (present.length === 0) return false;
    if (modseq !== null && modseq === folder.highest_modseq) return false;
    const useChangedSince = modseq !== null && folder.highest_modseq !== null;
    const sorted = [...present].sort((a, b) => a - b);
    const updates: FlagUpdate[] = [];
    const read = async (range: string, options: { uid: true; changedSince?: bigint }): Promise<void> => {
      for await (const m of client.fetch(range, { uid: true, flags: true }, options)) {
        if (!m.uid || !m.flags) continue;
        updates.push({
          uid: m.uid,
          seen: m.flags.has('\\Seen'),
          flagged: m.flags.has('\\Flagged'),
          answered: m.flags.has('\\Answered'),
          draft: m.flags.has('\\Draft'),
        });
      }
    };
    if (useChangedSince) await read(`${sorted[0]}:*`, { uid: true, changedSince: BigInt(folder.highest_modseq ?? '0') });
    else for (const part of chunk(sorted, 1000)) await read(compactUids(part), { uid: true });
    this.ctx.pipeline.applyFlags(folder, updates, this.pending);
    return this.pending.size > 0;
  }

  /** Gmail : un message archivé ailleurs quitte la réception mais reste dans « Tous les messages », que l'on ne synchronise pas. */
  private async findInGmailArchive(client: ImapFlow, vanished: Map<Id, string>): Promise<void> {
    const all = folderByRole(this.ctx, this.accountId, 'all');
    if (!all || !client.capabilities.has('X-GM-EXT-1')) return;
    const rows = [...vanished.keys()]
      .slice(0, 200)
      .map((id) => prep(this.ctx.db, "SELECT m.id, m.gm_msgid FROM messages m JOIN folders f ON f.id = m.folder_id WHERE m.id = ? AND f.role NOT IN ('drafts', 'all')").get(id) as { id: Id; gm_msgid: string | null } | undefined)
      .filter((r): r is { id: Id; gm_msgid: string } => !!r?.gm_msgid);
    if (rows.length === 0) return;
    try {
      await client.mailboxOpen(all.path, { readOnly: true });
      const found: Array<{ id: Id; uid: number }> = [];
      for (const r of rows) {
        const uid = (await searchUids(client, { emailId: r.gm_msgid }))[0];
        if (uid) found.push({ id: r.id, uid });
      }
      const free = found.filter((f) => !prep(this.ctx.db, 'SELECT 1 FROM messages WHERE folder_id = ? AND uid = ?').get(all.id, f.uid));
      this.ctx.pipeline.change(free.map((f) => f.id), 'moved', () => {
        for (const f of free) prep(this.ctx.db, 'UPDATE messages SET folder_id = ?, uid = ? WHERE id = ?').run(all.id, f.uid, f.id);
      });
      for (const f of free) vanished.delete(f.id);
    } catch (err) {
      this.checkRunning(client);
      this.log.warn({ err: errorMessage(err) }, 'recherche dans « Tous les messages » impossible');
    }
  }

  /** Supprime de la base ce qui n'existe plus nulle part ; reporte libellés et verrou sur une copie retrouvée. */
  private forgetVanished(vanished: Map<Id, string>): void {
    if (vanished.size === 0) return;
    const { db } = this.ctx;
    const heirs: Id[] = [];
    db.transaction(() => {
      for (const [id, messageId] of vanished) {
        if (!messageId) continue;
        const heir = prep(db, 'SELECT id FROM messages WHERE message_id = ? AND account_id = ? AND id <> ? ORDER BY created_at DESC LIMIT 1').get(messageId, this.accountId, id) as
          | { id: Id }
          | undefined;
        if (!heir || vanished.has(heir.id)) continue;
        prep(
          db,
          'INSERT OR IGNORE INTO message_labels (message_id, label_id, source, rule_id, created_at) SELECT ?, label_id, source, rule_id, created_at FROM message_labels WHERE message_id = ?',
        ).run(heir.id, id);
        prep(db, 'UPDATE messages SET conversation_locked = MAX(conversation_locked, (SELECT conversation_locked FROM messages WHERE id = ?)) WHERE id = ?').run(id, heir.id);
        heirs.push(heir.id);
      }
    })();
    this.ctx.pipeline.remove([...vanished.keys()]);
  }

  /** Dossiers non synchronisés (corbeille, indésirables…) où nos actions ont rangé des messages : on vérifie qu'ils y sont encore. */
  private async reconcileUnsynced(client: ImapFlow): Promise<void> {
    const { db, pipeline } = this.ctx;
    for (const folder of this.folders()) {
      if (folder.sync_enabled) continue;
      const rows = prep(db, 'SELECT id, uid, message_id FROM messages WHERE folder_id = ?').all(folder.id) as Array<Pick<MessageRow, 'id' | 'uid' | 'message_id'>>;
      if (rows.length === 0) continue;
      try {
        const mailbox = await client.mailboxOpen(folder.path, { readOnly: true });
        const uidValidity = String(mailbox.uidValidity);
        prep(db, 'UPDATE folders SET total = ?, uid_validity = ?, last_sync_at = ? WHERE id = ?').run(mailbox.exists, uidValidity, toIso(this.ctx.now()), folder.id);
        const settled = rows.filter((r) => !this.pending.has(r.id));
        const gone: Id[] = [];
        const placed = settled.filter((r) => r.uid > 0);
        if (folder.uid_validity !== null && folder.uid_validity !== uidValidity) {
          gone.push(...placed.map((r) => r.id));
        } else {
          for (const part of chunk(placed, 500)) {
            const present = new Set(mailbox.exists > 0 ? await searchUids(client, { uid: compactUids(part.map((r) => r.uid)) }) : []);
            gone.push(...part.filter((r) => !present.has(r.uid)).map((r) => r.id));
          }
        }
        for (const r of settled.filter((x) => x.uid < 0)) {
          const uid = r.message_id && mailbox.exists > 0 ? (await findByMessageId(client, r.message_id)).pop() : undefined;
          if (uid && !prep(db, 'SELECT 1 FROM messages WHERE folder_id = ? AND uid = ?').get(folder.id, uid)) {
            prep(db, 'UPDATE messages SET uid = ? WHERE id = ?').run(uid, r.id);
          } else gone.push(r.id);
        }
        pipeline.remove(gone);
      } catch (err) {
        this.checkRunning(client);
        this.log.warn({ folder: folder.path, err: errorMessage(err) }, 'vérification du dossier impossible');
      }
    }
  }

  // ───────────── Extraits en arrière-plan ─────────────

  /** Récupère les extraits manquants, du plus récent au plus ancien ; s'interrompt dès qu'un travail plus urgent arrive. */
  private async fetchPreviews(client: ImapFlow): Promise<void> {
    const { db, pipeline } = this.ctx;
    const markDone = prep(db, 'UPDATE messages SET preview_done = 1 WHERE id = ?');
    while (!this.stopped && !this.wantFull && !this.wantInbox) {
      const next = prep(
        db,
        `SELECT m.folder_id AS id, f.path FROM messages m JOIN folders f ON f.id = m.folder_id
         WHERE m.account_id = ? AND m.preview_done = 0 AND m.uid > 0 ORDER BY m.date DESC LIMIT 1`,
      ).get(this.accountId) as { id: Id; path: string } | undefined;
      if (!next) return;
      const rows = prep(
        db,
        'SELECT id, uid, parts_json FROM messages WHERE folder_id = ? AND preview_done = 0 AND uid > 0 ORDER BY date DESC LIMIT ?',
      ).all(next.id, PREVIEW_BATCH) as Array<{ id: Id; uid: number; parts_json: string }>;
      // Gmail suspend un compte qui télécharge trop en un jour ; le reste viendra demain, ou à l'ouverture du message.
      const today = Math.floor(this.ctx.now() / DAY_MS);
      if (this.excerptQuota.day !== today) this.excerptQuota = { day: today, used: 0 };
      if (this.excerptQuota.used >= this.ctx.config.tuning.excerptBytesPerDay) return;
      for (const r of rows) this.excerptQuota.used += excerptBytes(textTargetOf(r));
      try {
        if (!client.mailbox || client.mailbox.path !== next.path) await client.mailboxOpen(next.path, { readOnly: true });
        const excerpts = await fetchExcerpts(client, rows.map(textTargetOf));
        pipeline.applyPreviews(
          rows.filter((r) => excerpts.has(r.id)).map((r) => ({ id: r.id, ...(excerpts.get(r.id) ?? { text: '', snippet: '' }) })),
          { silent: false },
        );
      } catch (err) {
        this.checkRunning(client);
        this.log.warn({ folder: next.path, err: errorMessage(err) }, 'extraits illisibles, ignorés');
      }
      // Même sans réponse, on ne redemande pas : le corps complet viendra à l'ouverture.
      for (const r of rows) markDone.run(r.id);
    }
  }

  // ───────────── Connexion d'actions ─────────────

  private async opsClient(): Promise<ImapFlow> {
    const current = this.ops;
    if (current?.usable) {
      if (Date.now() - this.opsLastUsed < OPS_PROBE_AFTER_MS) return current;
      try {
        await withTimeout(current.noop(), 4000);
        if (current.usable) return current;
      } catch {
        // Connexion morte : on en ouvre une neuve.
      }
    }
    if (current) void closeImap(current);
    const client = this.newClient();
    await withTimeout(client.connect(), this.ctx.config.tuning.connectTimeoutMs + 5000);
    this.ops = client;
    return client;
  }

  private touchOps(): void {
    this.opsLastUsed = Date.now();
    clearTimeout(this.opsTimer);
    if (this.stopped) return;
    this.opsTimer = setTimeout(() => {
      const client = this.ops;
      this.ops = null;
      void closeImap(client);
    }, this.ctx.config.tuning.opsIdleMs);
    this.opsTimer.unref();
  }

  private toUpstream(err: unknown): unknown {
    if (err instanceof Error && err.name === 'ApiError') return err;
    const account = this.ctx.accounts.find(this.accountId);
    return upstream(classifyError(err, account ? this.ctx.accounts.imapEndpoint(account) : undefined).message);
  }

  /** Exécute `fn` sur la connexion d'actions, l'une après l'autre. Les erreurs deviennent des `ApiError` 502. */
  run<T>(fn: (client: ImapFlow) => Promise<T>, options: { dedicated?: boolean } = {}): Promise<T> {
    if (this.stopped) return Promise.reject(upstream('Ce compte est arrêté.'));
    if (options.dedicated) {
      return (async () => {
        const client = this.newClient();
        try {
          await withTimeout(client.connect(), this.ctx.config.tuning.connectTimeoutMs + 5000);
          return await fn(client);
        } catch (err) {
          throw this.toUpstream(err);
        } finally {
          void closeImap(client);
        }
      })();
    }
    const task = this.opsQueue.then(async () => {
      try {
        return await fn(await this.opsClient());
      } catch (err) {
        throw this.toUpstream(err);
      } finally {
        this.touchOps();
      }
    });
    this.opsQueue = task.catch(() => {});
    return task;
  }

  withMailbox<T>(path: string, options: MailboxOptions, fn: (client: ImapFlow) => Promise<T>): Promise<T> {
    // Relevé avant l'attente dans la file : la synchro peut relire le dossier entre-temps.
    const expected =
      options.uidValidity !== undefined
        ? options.uidValidity
        : ((prep(this.ctx.db, 'SELECT uid_validity AS v FROM folders WHERE account_id = ? AND path = ?').get(this.accountId, path) as { v: string | null } | undefined)?.v ?? null);
    return this.run(async (client) => {
      const lock = await client.getMailboxLock(path, { readOnly: options.readOnly ?? false });
      try {
        // Dossier recréé ou restauré : nos UID y désigneraient d'autres messages.
        const current = client.mailbox ? String(client.mailbox.uidValidity) : null;
        if (expected !== null && current !== expected) {
          this.request();
          throw new ApiError(409, 'conflict', 'Ce dossier a été recréé sur le serveur : Courrier le relit. Réessayez dans un instant.');
        }
        return await fn(client);
      } finally {
        lock.release();
      }
    }, options);
  }

  /** Dossier d'un rôle donné ; le crée sur le serveur s'il n'existe pas. */
  async ensureRoleFolder(role: FolderRole): Promise<FolderRow> {
    const existing = folderByRole(this.ctx, this.accountId, role);
    if (existing) return existing;
    // La liste des dossiers n'a peut-être pas encore été lue (compte tout neuf) : on ne crée rien avant d'avoir regardé.
    await this.run((client) => this.refreshFolders(client));
    const found = folderByRole(this.ctx, this.accountId, role);
    if (found) return found;
    const name = CREATED_FOLDER_NAMES[role];
    if (!name) throw upstream('Dossier introuvable sur le serveur.');
    const created = await this.run((client) => client.mailboxCreate([name]));
    const again = folderByRole(this.ctx, this.accountId, role);
    if (again) return again;
    const { db } = this.ctx;
    const row = prep(db, 'SELECT id FROM folders WHERE account_id = ? AND path = ?').get(this.accountId, created.path) as { id: Id } | undefined;
    const id = row?.id ?? newId();
    if (row) prep(db, 'UPDATE folders SET role = ?, sync_enabled = ? WHERE id = ?').run(role, +DEFAULT_SYNCED_ROLES.has(role), id);
    else {
      prep(db, 'INSERT INTO folders (id, account_id, path, name, role, role_locked, sync_enabled) VALUES (?, ?, ?, ?, ?, 1, ?)').run(
        id, this.accountId, created.path, name, role, +DEFAULT_SYNCED_ROLES.has(role),
      );
    }
    return this.ctx.accounts.folderRow(id);
  }
}
