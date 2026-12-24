/** Une session de synchro par compte actif. */
import type { ImapFlow } from 'imapflow';
import type { FolderRole, Id } from '@courrier/shared';
import type { AppContext } from '../../context';
import type { FolderRow } from '../../db/rows';
import { conflict } from '../../errors';
import { AccountSession, type MailboxOptions } from './session';

export class SyncManager {
  private readonly sessions = new Map<Id, AccountSession>();
  private running = false;

  constructor(private readonly ctx: AppContext) {}

  start(): void {
    this.running = true;
    for (const a of this.ctx.accounts.rows()) if (a.enabled) this.startAccount(a.id);
  }

  async stop(): Promise<void> {
    this.running = false;
    await Promise.all([...this.sessions.keys()].map((id) => this.stopAccount(id)));
  }

  startAccount(id: Id): void {
    if (!this.running || this.sessions.has(id)) return;
    const session = new AccountSession(this.ctx, id);
    this.sessions.set(id, session);
    session.start();
  }

  async stopAccount(id: Id): Promise<void> {
    const session = this.sessions.get(id);
    if (!session) return;
    this.sessions.delete(id);
    await session.stop();
  }

  /** Demande une passe complète, pour un compte ou pour tous. */
  request(id?: Id): void {
    if (id) this.sessions.get(id)?.request();
    else for (const s of this.sessions.values()) s.request();
  }

  /** Attend la fin d'une passe complète demandée maintenant. */
  async settle(id?: Id): Promise<void> {
    const targets = id ? [this.sessions.get(id)] : [...this.sessions.values()];
    await Promise.all(targets.map((s) => s?.nextRound()));
  }

  progress(id: Id): AccountSession['progress'] {
    return this.sessions.get(id)?.progress;
  }

  private session(id: Id): AccountSession {
    const s = this.sessions.get(id);
    if (!s) throw conflict('Ce compte est désactivé.');
    return s;
  }

  /** Ouvre un dossier sur la connexion d'actions du compte et y exécute `fn`. */
  async withMailbox<T>(accountId: Id, path: string, options: MailboxOptions, fn: (client: ImapFlow) => Promise<T>): Promise<T> {
    return this.session(accountId).withMailbox(path, options, fn);
  }

  async run<T>(accountId: Id, fn: (client: ImapFlow) => Promise<T>): Promise<T> {
    return this.session(accountId).run(fn);
  }

  async ensureRoleFolder(accountId: Id, role: FolderRole): Promise<FolderRow> {
    return this.session(accountId).ensureRoleFolder(role);
  }

  markPending(accountId: Id, messageIds: Id[]): void {
    const s = this.sessions.get(accountId);
    for (const id of messageIds) s?.pending.add(id);
  }

  clearPending(accountId: Id, messageIds: Id[]): void {
    const s = this.sessions.get(accountId);
    for (const id of messageIds) s?.pending.delete(id);
  }
}
