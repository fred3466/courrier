/** Comptes : validation, enregistrement (secret chiffré), dossiers. */
import {
  PALETTE,
  type Account,
  type AccountCreate,
  type AccountStatus,
  type ConnectionTestResult,
  type Folder,
  type FolderRole,
  type Id,
  type ServerEndpoint,
} from '@courrier/shared';
import type { AppContext } from '../context';
import { prep } from '../db/index';
import type { AccountRow, FolderRow } from '../db/rows';
import { conflict, invalid, notFound } from '../errors';
import { asObject, isEmail, optBool, optColor, optEnum, optInt, optString, reqString, type Dict } from '../http/validate';
import { newId, toIso } from '../util';
import { testConnection, type Credentials } from './connect';
import { presetById } from './providers';

const FOLDER_ROLES: readonly FolderRole[] = ['inbox', 'sent', 'drafts', 'trash', 'spam', 'archive', 'all', 'other'];

function parseEndpoint(value: unknown, label: string): ServerEndpoint {
  const o = asObject(value);
  const host = reqString(o, 'host', `${label} : serveur`, 255);
  if (!/^[a-z0-9._:\-[\]]+$/i.test(host)) throw invalid(`Champ « ${label} : serveur » invalide.`);
  const port = optInt(o, 'port', 1, 65535, `${label} : port`);
  if (port === undefined) throw invalid(`Champ « ${label} : port » obligatoire.`);
  const security = optEnum(o, 'security', ['tls', 'starttls', 'none'] as const, `${label} : sécurité`);
  if (!security) throw invalid(`Champ « ${label} : sécurité » obligatoire.`);
  const allowInvalidCert = optBool(o, 'allowInvalidCert', `${label} : certificat`);
  return { host, port, security, ...(allowInvalidCert ? { allowInvalidCert: true } : {}) };
}

/** Google affiche ses mots de passe d'application par groupes de quatre : les espaces n'en font pas partie. */
function normalizePassword(password: string, authKind: string | undefined): string {
  return authKind === 'app-password' && /^(?:[a-z0-9]{4}\s+){3}[a-z0-9]{4}$/i.test(password.trim()) ? password.replace(/\s+/g, '') : password;
}

export class AccountService {
  private self: Set<string> | null = null;

  constructor(private readonly ctx: AppContext) {}

  // ───────────── Lecture ─────────────

  rows(): AccountRow[] {
    return prep(this.ctx.db, 'SELECT * FROM accounts ORDER BY position, created_at').all() as AccountRow[];
  }

  row(id: Id): AccountRow {
    const row = prep(this.ctx.db, 'SELECT * FROM accounts WHERE id = ?').get(id) as AccountRow | undefined;
    if (!row) throw notFound('Compte');
    return row;
  }

  find(id: Id): AccountRow | undefined {
    return prep(this.ctx.db, 'SELECT * FROM accounts WHERE id = ?').get(id) as AccountRow | undefined;
  }

  list(): Account[] {
    return this.rows().map((r) => this.toAccount(r));
  }

  /** Toutes les adresses de l'utilisateur, en minuscules. */
  selfAddresses(): ReadonlySet<string> {
    if (!this.self) {
      this.self = new Set();
      for (const r of this.rows()) {
        this.self.add(r.email.toLowerCase());
        if (r.username.includes('@')) this.self.add(r.username.toLowerCase());
      }
    }
    return this.self;
  }

  imapEndpoint(r: AccountRow): ServerEndpoint {
    return { host: r.imap_host, port: r.imap_port, security: r.imap_security, ...(r.imap_allow_invalid_cert ? { allowInvalidCert: true } : {}) };
  }

  smtpEndpoint(r: AccountRow): ServerEndpoint {
    return { host: r.smtp_host, port: r.smtp_port, security: r.smtp_security, ...(r.smtp_allow_invalid_cert ? { allowInvalidCert: true } : {}) };
  }

  credentials(r: AccountRow): Credentials {
    return { username: r.username, password: this.ctx.secrets.decrypt(r.secret_enc) };
  }

  toAccount(r: AccountRow): Account {
    return {
      id: r.id,
      email: r.email,
      displayName: r.display_name,
      label: r.label,
      color: r.color,
      ...(r.provider_id ? { providerId: r.provider_id } : {}),
      imap: this.imapEndpoint(r),
      smtp: this.smtpEndpoint(r),
      username: r.username,
      authKind: r.auth_kind,
      enabled: !!r.enabled,
      ...(r.signature ? { signature: r.signature } : {}),
      syncDays: r.sync_days,
      status: this.status(r),
      createdAt: r.created_at,
    };
  }

  status(r: AccountRow): AccountStatus {
    const progress = this.ctx.sync.progress(r.id);
    return {
      state: r.enabled ? r.state : 'disabled',
      ...(r.last_sync_at ? { lastSyncAt: r.last_sync_at } : {}),
      ...(r.enabled && r.last_error ? { error: r.last_error } : {}),
      ...(r.enabled && progress ? { progress } : {}),
    };
  }

  /** Met à jour l'état d'un compte et le diffuse. */
  setStatus(id: Id, patch: { state?: AccountRow['state']; error?: string | null; lastSyncAt?: string; initialSyncDone?: boolean }): void {
    const row = this.find(id);
    if (!row) return;
    prep(this.ctx.db, 'UPDATE accounts SET state = ?, last_error = ?, last_sync_at = ?, initial_sync_done = ? WHERE id = ?').run(
      patch.state ?? row.state,
      patch.error === undefined ? row.last_error : patch.error,
      patch.lastSyncAt ?? row.last_sync_at,
      patch.initialSyncDone === undefined ? row.initial_sync_done : +patch.initialSyncDone,
      id,
    );
    this.publishStatus(id);
  }

  publishStatus(id: Id): void {
    const row = this.find(id);
    if (row) this.ctx.bus.publish({ type: 'account.status', accountId: id, status: this.status(row) });
  }

  // ───────────── Écriture ─────────────

  private parseCreate(body: unknown): AccountCreate {
    const o = asObject(body);
    const email = reqString(o, 'email', 'adresse', 320);
    if (!isEmail(email)) throw invalid('Adresse e-mail invalide.');
    const authKind = optEnum(o, 'authKind', ['password', 'app-password', 'oauth2'] as const) ?? 'password';
    if (authKind === 'oauth2') {
      throw invalid("La connexion OAuth2 n'est pas encore gérée : choisissez un mot de passe (ou un mot de passe d'application).");
    }
    const password = optString(o, 'password', 'mot de passe', 4096);
    if (!password) throw invalid('Mot de passe obligatoire.');
    return {
      email,
      displayName: (optString(o, 'displayName', 'nom affiché', 200) ?? '').replace(/[\r\n]+/g, ' ').trim() || (email.split('@')[0] ?? email),
      imap: parseEndpoint(o.imap, 'IMAP'),
      smtp: parseEndpoint(o.smtp, 'SMTP'),
      username: (optString(o, 'username', 'identifiant', 320) ?? '').trim() || email,
      password: normalizePassword(password, authKind),
      authKind,
      ...this.parseOptional(o),
    };
  }

  private parseOptional(o: Dict): Pick<AccountCreate, 'label' | 'color' | 'providerId' | 'signature' | 'syncDays'> {
    const label = optString(o, 'label', 'nom court', 100)?.trim();
    const color = optColor(o, 'color');
    const providerId = optString(o, 'providerId', 'fournisseur', 60);
    const signature = optString(o, 'signature', 'signature', 20_000);
    const syncDays = optInt(o, 'syncDays', 0, 36_500, "profondeur d'historique");
    return {
      ...(label ? { label } : {}),
      ...(color ? { color } : {}),
      ...(providerId ? { providerId } : {}),
      ...(signature !== undefined ? { signature } : {}),
      ...(syncDays !== undefined ? { syncDays } : {}),
    };
  }

  test(body: unknown): Promise<ConnectionTestResult> {
    const input = this.parseCreate(body);
    return testConnection(input.imap, input.smtp, input, this.ctx.config.tuning.connectTimeoutMs);
  }

  private async verify(imap: ServerEndpoint, smtp: ServerEndpoint, cred: Credentials): Promise<void> {
    const result = await testConnection(imap, smtp, cred, this.ctx.config.tuning.connectTimeoutMs);
    if (result.imap.ok && result.smtp.ok) return;
    const parts: string[] = [];
    if (!result.imap.ok) parts.push(`Réception (IMAP) : ${result.imap.error ?? 'échec'}`);
    if (!result.smtp.ok) parts.push(`Envoi (SMTP) : ${result.smtp.error ?? 'échec'}`);
    throw invalid(parts.join(' '), result);
  }

  /** Nom du domaine ; celui du serveur si l'adresse est déjà là par un autre serveur. */
  private defaultLabel({ email, imap }: AccountCreate): string {
    const domain = email.split('@')[1]?.split('.')[0] || email;
    return this.rows().some((r) => r.label === domain) ? imap.host : domain;
  }

  async create(body: unknown): Promise<Account> {
    const input = this.parseCreate(body);
    const exists = (): boolean => !!prep(this.ctx.db, 'SELECT 1 FROM accounts WHERE email = ? COLLATE NOCASE AND imap_host = ? COLLATE NOCASE').get(input.email, input.imap.host);
    if (exists()) throw conflict(`Le compte ${input.email} sur ${input.imap.host} est déjà enregistré.`);
    await this.verify(input.imap, input.smtp, input);
    if (exists()) throw conflict(`Le compte ${input.email} sur ${input.imap.host} est déjà enregistré.`);

    const { db } = this.ctx;
    const count = (prep(db, 'SELECT COUNT(*) AS n FROM accounts').get() as { n: number }).n;
    const used = new Set(this.rows().map((r) => r.color));
    const id = newId();
    db.transaction(() => {
      prep(
        db,
        `INSERT INTO accounts (id, email, display_name, label, color, provider_id, imap_host, imap_port, imap_security, smtp_host, smtp_port,
           smtp_security, imap_allow_invalid_cert, smtp_allow_invalid_cert, username, auth_kind, secret_enc, signature, sync_days, position, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id, input.email, input.displayName, input.label ?? this.defaultLabel(input),
        input.color ?? PALETTE.find((c) => !used.has(c)) ?? PALETTE[count % PALETTE.length] ?? '#2563eb', input.providerId ?? null,
        input.imap.host, input.imap.port, input.imap.security, input.smtp.host, input.smtp.port, input.smtp.security,
        +!!input.imap.allowInvalidCert, +!!input.smtp.allowInvalidCert, input.username, input.authKind, this.ctx.secrets.encrypt(input.password),
        input.signature ?? null, input.syncDays ?? this.ctx.settings.get().sync.defaultSyncDays, count, toIso(this.ctx.now()),
      );
    })();
    this.selfChanged([input.email, input.username]);
    this.ctx.bus.emitInternal({ type: 'account.created', accountId: id });
    this.ctx.sync.startAccount(id);
    return this.toAccount(this.row(id));
  }

  async update(id: Id, body: unknown): Promise<Account> {
    const row = this.row(id);
    const o = asObject(body);
    const authKind = optEnum(o, 'authKind', ['password', 'app-password', 'oauth2'] as const);
    if (authKind === 'oauth2') throw invalid("La connexion OAuth2 n'est pas encore gérée.");
    const imap = o.imap !== undefined ? parseEndpoint(o.imap, 'IMAP') : this.imapEndpoint(row);
    const smtp = o.smtp !== undefined ? parseEndpoint(o.smtp, 'SMTP') : this.smtpEndpoint(row);
    const username = optString(o, 'username', 'identifiant', 320)?.trim() || row.username;
    // Champ laissé vide dans le formulaire : on garde le mot de passe enregistré.
    const newPassword = optString(o, 'password', 'mot de passe', 4096) || undefined;
    const enabled = optBool(o, 'enabled') ?? !!row.enabled;
    const displayName = optString(o, 'displayName', 'nom affiché', 200)?.replace(/[\r\n]+/g, ' ').trim();
    const rest = this.parseOptional(o);

    const connectionChanged =
      newPassword !== undefined || username !== row.username ||
      JSON.stringify(imap) !== JSON.stringify(this.imapEndpoint(row)) || JSON.stringify(smtp) !== JSON.stringify(this.smtpEndpoint(row));
    const password = newPassword !== undefined ? normalizePassword(newPassword, authKind ?? row.auth_kind) : this.credentials(row).password;
    if (connectionChanged && enabled) await this.verify(imap, smtp, { username, password });

    const syncDays = rest.syncDays ?? row.sync_days;
    const { db } = this.ctx;
    prep(
      db,
      `UPDATE accounts SET display_name = ?, label = ?, color = ?, provider_id = ?, imap_host = ?, imap_port = ?, imap_security = ?, smtp_host = ?,
         smtp_port = ?, smtp_security = ?, imap_allow_invalid_cert = ?, smtp_allow_invalid_cert = ?, username = ?, auth_kind = ?, secret_enc = ?,
         enabled = ?, signature = ?, sync_days = ? WHERE id = ?`,
    ).run(
      displayName || row.display_name, rest.label ?? row.label, rest.color ?? row.color, rest.providerId ?? row.provider_id,
      imap.host, imap.port, imap.security, smtp.host, smtp.port, smtp.security, +!!imap.allowInvalidCert, +!!smtp.allowInvalidCert,
      username, authKind ?? row.auth_kind, newPassword !== undefined ? this.ctx.secrets.encrypt(password) : row.secret_enc,
      +enabled, rest.signature ?? row.signature, syncDays, id,
    );
    if (syncDays !== row.sync_days) {
      // Fenêtre modifiée : la prochaine passe relit la liste des messages (ceux déjà connus sont conservés).
      prep(db, 'UPDATE folders SET uid_next = NULL WHERE account_id = ?').run(id);
    }
    if (username !== row.username) this.selfChanged([username]);
    if (!enabled) {
      await this.ctx.sync.stopAccount(id);
      this.publishStatus(id);
    } else if (connectionChanged || !row.enabled || syncDays !== row.sync_days) {
      prep(db, "UPDATE accounts SET state = 'idle', last_error = NULL WHERE id = ?").run(id);
      await this.ctx.sync.stopAccount(id);
      this.ctx.sync.startAccount(id);
    }
    if (rest.color && rest.color !== row.color) this.ctx.overview.schedule();
    return this.toAccount(this.row(id));
  }

  async remove(id: Id): Promise<void> {
    this.row(id);
    await this.ctx.sync.stopAccount(id);
    const { db } = this.ctx;
    const drafts = prep(db, 'SELECT id FROM drafts WHERE account_id = ?').all(id) as Array<{ id: Id }>;
    for (const d of drafts) this.ctx.drafts.deleteLocal(d.id);
    const messages = (prep(db, 'SELECT id FROM messages WHERE account_id = ?').all(id) as Array<{ id: Id }>).map((r) => r.id);
    this.ctx.pipeline.remove(messages, { silent: messages.length > 60 });
    prep(db, 'DELETE FROM accounts WHERE id = ?').run(id);
    this.self = null;
    this.ctx.bus.emitInternal({ type: 'account.removed', accountId: id });
    this.ctx.overview.schedule();
  }

  /** Une nouvelle adresse est « à moi » : les messages déjà reçus de cette adresse deviennent des envois. */
  private selfChanged(addresses: string[]): void {
    this.self = null;
    const { db } = this.ctx;
    const ids: Id[] = [];
    const concerned = prep(db, "SELECT id FROM messages WHERE lower(from_addr) = ? AND direction = 'in'");
    for (const a of addresses) if (a.includes('@')) ids.push(...(concerned.all(a.toLowerCase()) as Array<{ id: Id }>).map((r) => r.id));
    this.ctx.pipeline.change([...new Set(ids)], 'flags', () => {
      const set = prep(db, "UPDATE messages SET direction = 'out' WHERE id = ?");
      for (const id of ids) set.run(id);
    });
  }

  // ───────────── Dossiers ─────────────

  folderRow(id: Id): FolderRow {
    const row = prep(this.ctx.db, 'SELECT * FROM folders WHERE id = ?').get(id) as FolderRow | undefined;
    if (!row) throw notFound('Dossier');
    return row;
  }

  toFolder(r: FolderRow): Folder {
    const n = prep(this.ctx.db, 'SELECT COUNT(*) AS n FROM messages WHERE folder_id = ? AND seen = 0').get(r.id) as { n: number };
    return { id: r.id, accountId: r.account_id, path: r.path, name: r.name, role: r.role, syncEnabled: !!r.sync_enabled, total: r.total, unread: n.n };
  }

  folders(accountId: Id): Folder[] {
    this.row(accountId);
    const order: Record<FolderRole, number> = { inbox: 0, drafts: 1, sent: 2, archive: 3, all: 4, other: 5, spam: 6, trash: 7 };
    return (prep(this.ctx.db, 'SELECT * FROM folders WHERE account_id = ?').all(accountId) as FolderRow[])
      .sort((a, b) => order[a.role] - order[b.role] || a.path.localeCompare(b.path, 'fr'))
      .map((r) => this.toFolder(r));
  }

  updateFolder(id: Id, body: unknown): Folder {
    const row = this.folderRow(id);
    const o = asObject(body);
    const syncEnabled = optBool(o, 'syncEnabled') ?? !!row.sync_enabled;
    const role = optEnum(o, 'role', FOLDER_ROLES, 'rôle') ?? row.role;
    if (row.role === 'inbox' && (role !== 'inbox' || !syncEnabled)) throw invalid('La boîte de réception est toujours synchronisée et garde son rôle.');
    if (role === 'inbox' && row.role !== 'inbox') throw invalid('Un seul dossier peut être la boîte de réception.');
    const { db } = this.ctx;
    const affected: Id[] = [];
    if (role !== row.role) {
      const concerned = [row.id];
      if (role !== 'other') {
        // Un rôle n'appartient qu'à un dossier : l'ancien titulaire redevient ordinaire.
        for (const other of prep(db, 'SELECT * FROM folders WHERE account_id = ? AND role = ? AND id <> ?').all(row.account_id, role, id) as FolderRow[]) {
          prep(db, "UPDATE folders SET role = 'other', role_locked = 1 WHERE id = ?").run(other.id);
          concerned.push(other.id);
        }
      }
      prep(db, 'UPDATE folders SET role = ?, role_locked = 1 WHERE id = ?').run(role, id);
      const structural = (r: FolderRole): boolean => r === 'drafts' || r === 'sent';
      for (const folderId of concerned) {
        // Envoyés et Brouillons changent la nature des messages : on relit le dossier.
        if (structural(role) || structural(row.role)) this.ctx.pipeline.resetFolder(folderId, { keepLocalDrafts: true });
        else affected.push(...(prep(db, 'SELECT id FROM messages WHERE folder_id = ?').all(folderId) as Array<{ id: Id }>).map((r) => r.id));
      }
    }
    if (syncEnabled !== !!row.sync_enabled) {
      prep(db, 'UPDATE folders SET sync_enabled = ? WHERE id = ?').run(+syncEnabled, id);
      if (!syncEnabled) this.ctx.pipeline.resetFolder(id, { keepLocalDrafts: true });
    }
    if (affected.length) this.ctx.pipeline.change(affected, 'moved', () => {});
    this.ctx.sync.request(row.account_id);
    return this.toFolder(this.folderRow(id));
  }

  /** Faux si le fournisseur range lui-même une copie dans Envoyés (Gmail). */
  needsSentCopy(r: AccountRow): boolean {
    if (presetById(r.provider_id)?.savesSentCopy) return false;
    return !/(^|\.)(gmail|googlemail)\.com$/i.test(r.smtp_host) && !/(^|\.)(outlook|office365)\.com$/i.test(r.smtp_host);
  }
}
