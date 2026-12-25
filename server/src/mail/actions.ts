/** Actions sur les messages : appliquées en base d'abord, puis sur le serveur ; annulées si celui-ci refuse. */
import type { FolderRole, Id, MessageAction } from '@courrier/shared';
import type { AppContext } from '../context';
import { prep } from '../db/index';
import { MESSAGE_LIST_COLUMNS, type FolderRow, type MessageListRow } from '../db/rows';
import { invalid, notFound, upstream } from '../errors';
import { asObject } from '../http/validate';
import { visibleMessages } from '../organizer/aggregates';
import { chunk, compactUids, errorMessage } from '../util';
import { folderByRole } from './pipeline';
import { moveMessages, type MoveResult } from './safe-imap';

type ActionName = MessageAction['action'];

const ACTIONS: readonly ActionName[] = ['markRead', 'markUnread', 'flag', 'unflag', 'archive', 'trash', 'spam', 'moveToInbox'];
const FLAG_ACTIONS: Partial<Record<ActionName, { column: 'seen' | 'flagged'; flag: string; value: 0 | 1 }>> = {
  markRead: { column: 'seen', flag: '\\Seen', value: 1 },
  markUnread: { column: 'seen', flag: '\\Seen', value: 0 },
  flag: { column: 'flagged', flag: '\\Flagged', value: 1 },
  unflag: { column: 'flagged', flag: '\\Flagged', value: 0 },
};
const MOVE_TARGETS: Partial<Record<ActionName, FolderRole>> = { archive: 'archive', trash: 'trash', spam: 'spam', moveToInbox: 'inbox' };

export function parseAction(body: unknown): ActionName {
  const action = asObject(body).action;
  if (typeof action !== 'string' || !(ACTIONS as readonly string[]).includes(action)) throw invalid('Action inconnue.');
  return action as ActionName;
}

export class ActionService {
  constructor(private readonly ctx: AppContext) {}

  private select(where: string, param: string): MessageListRow[] {
    return prep(this.ctx.db, `SELECT ${MESSAGE_LIST_COLUMNS} FROM messages m JOIN folders f ON f.id = m.folder_id WHERE ${where}`).all(param) as MessageListRow[];
  }

  /** Action sur un message ; ses autres copies (même Message-ID) suivent quand c'est cohérent. */
  async onMessage(id: Id, action: ActionName): Promise<void> {
    const targets = this.messageTargets(id, action);
    if (!targets) throw notFound('Message');
    await this.apply(targets, action);
  }

  /** Même action sur plusieurs messages, en une seule opération par dossier ; les messages disparus sont ignorés. */
  async onMessages(ids: Id[], action: ActionName): Promise<void> {
    const targets = new Map<Id, MessageListRow>();
    for (const id of ids) for (const t of this.messageTargets(id, action) ?? []) targets.set(t.id, t);
    await this.apply([...targets.values()], action);
  }

  private messageTargets(id: Id, action: ActionName): MessageListRow[] | null {
    const row = this.select('m.id = ?', id)[0];
    if (!row) return null;
    const copies = row.message_id ? this.select('m.message_id = ?', row.message_id).filter((c) => c.folder_role !== 'drafts') : [row];
    if (!copies.some((c) => c.id === row.id)) copies.push(row);
    if (FLAG_ACTIONS[action]) return copies;
    if (action === 'archive') return copies.filter((c) => c.folder_role === 'inbox');
    if (action === 'trash') return copies.filter((c) => c.folder_role !== 'trash');
    if (action === 'spam') return copies.filter((c) => c.folder_role !== 'spam' && c.folder_role !== 'sent');
    return row.folder_role === 'inbox' ? [] : [row];
  }

  async onConversation(id: Id, action: ActionName): Promise<void> {
    this.ctx.conversations.row(id);
    await this.apply(this.conversationTargets(id, action), action);
  }

  private conversationTargets(id: Id, action: ActionName): MessageListRow[] {
    const all = this.ctx.conversations.messageRows(id).filter((m) => m.folder_role !== 'drafts');
    const { visible } = visibleMessages(all);
    const last = visible[visible.length - 1];
    const withCopies = (m: MessageListRow | undefined): MessageListRow[] =>
      !m ? [] : m.message_id ? all.filter((x) => x.message_id === m.message_id) : [m];
    switch (action) {
      case 'markRead':
      case 'unflag':
        return all;
      case 'markUnread':
        // Comme dans les clients usuels : le dernier message reçu redevient non lu.
        return withCopies([...visible].reverse().find((m) => m.direction === 'in') ?? last);
      case 'flag':
        return withCopies(last);
      case 'archive':
        return all.filter((m) => m.folder_role === 'inbox');
      case 'trash':
        return all.filter((m) => m.folder_role !== 'trash');
      case 'spam':
        return all.filter((m) => m.folder_role !== 'spam' && m.folder_role !== 'sent' && m.folder_role !== 'trash');
      case 'moveToInbox': {
        // Les messages reçus encore visibles d'abord (archive) ; à défaut ceux de la corbeille ou des indésirables.
        const candidates = visible.filter((m) => m.folder_role !== 'inbox' && m.folder_role !== 'sent');
        const received = candidates.filter((m) => m.direction === 'in');
        return received.length ? received : candidates;
      }
    }
  }

  private async apply(targets: MessageListRow[], action: ActionName): Promise<void> {
    if (targets.length === 0) return;
    const flag = FLAG_ACTIONS[action];
    const work = flag ? this.applyFlag(targets, flag) : this.applyMove(targets, MOVE_TARGETS[action] ?? 'inbox');
    await this.settle(work, targets[0]?.account_id ?? '');
  }

  /** Attend le serveur un temps raisonnable ; au-delà, l'opération continue seule et une erreur tardive s'affiche sur le compte. */
  private async settle(work: Promise<void>, accountId: Id): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<'late'>((resolve) => {
      timer = setTimeout(() => resolve('late'), this.ctx.config.tuning.actionWaitMs);
    });
    try {
      const outcome = await Promise.race([work.then(() => 'done' as const), late]);
      if (outcome === 'late') {
        work.catch((err: unknown) => {
          this.ctx.log.warn({ accountId, err: errorMessage(err) }, 'action annulée après coup');
          this.ctx.accounts.setStatus(accountId, { error: errorMessage(err) });
        });
      }
    } finally {
      clearTimeout(timer);
    }
  }

  private groupByFolder(rows: MessageListRow[]): Map<Id, MessageListRow[]> {
    const groups = new Map<Id, MessageListRow[]>();
    for (const r of rows) {
      const list = groups.get(r.folder_id);
      if (list) list.push(r);
      else groups.set(r.folder_id, [r]);
    }
    return groups;
  }

  /** Lance un travail par groupe ; toutes les erreurs sont traitées, la première est renvoyée à l'appelant. */
  private async all(jobs: Array<Promise<void>>): Promise<void> {
    const results = await Promise.allSettled(jobs);
    const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
    if (failed) throw failed.reason;
  }

  private async applyFlag(rows: MessageListRow[], flag: { column: 'seen' | 'flagged'; flag: string; value: 0 | 1 }): Promise<void> {
    const { db, pipeline, sync } = this.ctx;
    const targets = rows.filter((r) => r[flag.column] !== flag.value);
    if (targets.length === 0) return;
    const set = prep(db, `UPDATE messages SET ${flag.column} = ? WHERE id = ?`);
    pipeline.change(targets.map((r) => r.id), 'flags', () => {
      for (const r of targets) set.run(flag.value, r.id);
    });
    await this.all(
      [...this.groupByFolder(targets)].map(async ([folderId, group]) => {
        const folder = this.ctx.accounts.folderRow(folderId);
        const ids = group.map((r) => r.id);
        sync.markPending(folder.account_id, ids);
        try {
          await sync.withMailbox(folder.account_id, folder.path, {}, async (client) => {
            const uids: number[] = [];
            for (const r of group) uids.push(await this.ctx.bodies.resolveUid(client, r));
            for (const part of chunk(uids, 500)) {
              const range = compactUids(part);
              const ok = flag.value
                ? await client.messageFlagsAdd(range, [flag.flag], { uid: true })
                : await client.messageFlagsRemove(range, [flag.flag], { uid: true });
              if (!ok) throw upstream('Le serveur a refusé la modification.');
            }
          });
        } catch (err) {
          pipeline.change(ids, 'flags', () => {
            for (const r of group) set.run(r[flag.column], r.id);
          });
          throw err;
        } finally {
          sync.clearPending(folder.account_id, ids);
        }
      }),
    );
  }

  private async targetFolder(accountId: Id, role: FolderRole): Promise<FolderRow> {
    // Gmail n'a pas de dossier d'archive : archiver, c'est ne garder que « Tous les messages ».
    if (role === 'archive') {
      const found = folderByRole(this.ctx, accountId, 'archive') ?? folderByRole(this.ctx, accountId, 'all');
      if (found) return found;
    }
    return folderByRole(this.ctx, accountId, role) ?? this.ctx.sync.ensureRoleFolder(accountId, role);
  }

  private async applyMove(rows: MessageListRow[], role: FolderRole): Promise<void> {
    await this.all([...this.groupByFolder(rows)].map(([folderId, group]) => this.moveGroup(folderId, group, role)));
  }

  private async moveGroup(folderId: Id, group: MessageListRow[], role: FolderRole): Promise<void> {
    const { db, pipeline, sync } = this.ctx;
    const source = this.ctx.accounts.folderRow(folderId);
    const target = await this.targetFolder(source.account_id, role);
    if (target.id === source.id) return;
    const ids = group.map((r) => r.id);
    const place = prep(db, 'UPDATE messages SET folder_id = ?, uid = ? WHERE id = ?');
    sync.markPending(source.account_id, ids);
    try {
      pipeline.change(ids, 'moved', () => {
        for (const id of ids) place.run(target.id, pipeline.nextPlaceholderUid(), id);
      });
      const uids = new Map<Id, number>();
      const giveBack = (rows: MessageListRow[]): void => {
        pipeline.change(rows.map((r) => r.id), 'moved', () => {
          for (const r of rows) {
            const taken = prep(db, 'SELECT 1 FROM messages WHERE folder_id = ? AND uid = ? AND id <> ?').get(source.id, r.uid, r.id);
            place.run(source.id, taken ? pipeline.nextPlaceholderUid() : r.uid, r.id);
          }
        });
        // Le serveur a le dernier mot : une passe remet la base d'accord avec lui.
        sync.request(source.account_id);
      };
      let result: MoveResult;
      try {
        result = await sync.withMailbox(source.account_id, source.path, { uidValidity: source.uid_validity }, async (client) => {
          for (const r of group) uids.set(r.id, await this.ctx.bodies.resolveUid(client, r));
          return moveMessages(client, [...uids.values()], target.path);
        });
      } catch (err) {
        giveBack(group);
        throw err;
      }
      const isMoved = (r: MessageListRow): boolean => result.moved.has(uids.get(r.id) ?? 0);
      const kept = group.filter((r) => !isMoved(r));
      if (kept.length) giveBack(kept);
      const { uidMap } = result;
      const orphans: Id[] = [];
      db.transaction(() => {
        for (const r of group.filter(isMoved)) {
          const uid = uidMap.get(uids.get(r.id) ?? 0);
          if (uid) {
            // La synchro a pu enregistrer le message dans son nouveau dossier avant nous : notre ligne l'emporte.
            const twin = prep(db, 'SELECT id FROM messages WHERE folder_id = ? AND uid = ? AND id <> ?').get(target.id, uid, r.id) as { id: Id } | undefined;
            if (twin) pipeline.remove([twin.id]);
            place.run(target.id, uid, r.id);
          } else if (!r.message_id && target.sync_enabled) {
            // Ni UID annoncé, ni Message-ID : la synchro du dossier cible le retrouvera comme nouveau.
            orphans.push(r.id);
          }
        }
      })();
      pipeline.remove(orphans);
      if (uidMap.size < result.moved.size && target.sync_enabled) sync.request(source.account_id);
      if (result.error) throw result.error;
    } finally {
      sync.clearPending(source.account_id, ids);
    }
  }
}
