/** Compteurs de l'accueil ; diffusés de façon regroupée après chaque changement. */
import type { Id, Overview } from '@courrier/shared';
import type { AppContext } from '../context';
import { prep } from '../db/index';

export class OverviewService {
  private timer: NodeJS.Timeout | undefined;
  private stopped = false;

  constructor(private readonly ctx: AppContext) {}

  /** Remplaçable par le module Libellés (non-lus et chaleur par libellé). */
  byLabel: () => Overview['byLabel'] = () => ({});

  get(): Overview {
    const { db, accounts } = this.ctx;
    const byAccount: Record<Id, { unread: number }> = {};
    const rows = accounts.rows();
    for (const a of rows) byAccount[a.id] = { unread: 0 };
    let inboxUnread = 0;
    const unread = prep(
      db,
      "SELECT m.account_id AS id, COUNT(*) AS n FROM messages m JOIN folders f ON f.id = m.folder_id WHERE f.role = 'inbox' AND m.seen = 0 GROUP BY m.account_id",
    ).all() as Array<{ id: Id; n: number }>;
    for (const u of unread) {
      byAccount[u.id] = { unread: u.n };
      inboxUnread += u.n;
    }
    const count = prep(db, 'SELECT COUNT(*) AS n FROM conversations WHERE in_inbox = 1 AND live = 1 AND message_count > 0').get() as { n: number };
    return {
      inboxUnread,
      inboxCount: count.n,
      draftCount: this.ctx.drafts.count(),
      byAccount,
      byLabel: this.byLabel(),
      syncing: rows.some((a) => a.enabled && a.state === 'syncing'),
    };
  }

  schedule(): void {
    if (this.timer || this.stopped) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      if (!this.stopped) this.ctx.bus.publish({ type: 'overview', overview: this.get() });
    }, this.ctx.config.tuning.overviewThrottleMs);
    this.timer.unref();
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.timer);
  }
}
