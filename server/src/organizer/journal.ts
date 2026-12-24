/**
 * Compare l'état d'organisation (libellés effectifs, priorité effective) avant et après une modification,
 * et diffuse les différences une fois la transaction validée.
 */
import { effectivePriority, type Id, type Priority } from '@courrier/shared';
import type { AppContext } from '../context';
import { prep } from '../db/index';
import { loadConversationLabels } from './labels';
import { newTouched, type Touched } from './types';

export interface ConversationState {
  labels: ReadonlySet<Id>;
  priority: Priority;
}

const NOTHING: ReadonlySet<Id> = new Set();

export class OrganizationJournal {
  private added: Array<{ id: Id; labelId: Id }> = [];
  private reprioritized = new Set<Id>();
  private readonly labels = new Set<Id>();

  constructor(private readonly ctx: AppContext) {}

  snapshot(ids: Iterable<Id>): Map<Id, ConversationState> {
    const { db } = this.ctx;
    const list = [...new Set(ids)];
    const labels = loadConversationLabels(db, list);
    const priorities = new Map((prep(db, 'SELECT id, priority FROM labels').all() as Array<{ id: Id; priority: Priority }>).map((l) => [l.id, l.priority]));
    const rows = prep(db, 'SELECT id, priority FROM conversations WHERE id IN (SELECT value FROM json_each(?))').all(JSON.stringify(list)) as Array<{ id: Id; priority: Priority | null }>;
    return new Map(
      rows.map((r) => {
        const own = labels.get(r.id) ?? NOTHING;
        return [r.id, { labels: own, priority: effectivePriority(r.priority, [...own].map((l) => priorities.get(l) ?? 2)) }];
      }),
    );
  }

  /** Note ce qui a changé depuis `before` ; une conversation absente de `before` partait sans libellé, en priorité normale. */
  record(before: Map<Id, ConversationState>, ids: Iterable<Id>): void {
    const after = this.snapshot(ids);
    for (const [id, now] of after) {
      const was = before.get(id);
      for (const l of now.labels) if (!was?.labels.has(l)) this.added.push({ id, labelId: l });
      if (now.priority !== (was?.priority ?? 2)) this.reprioritized.add(id);
      for (const l of now.labels) this.labels.add(l);
      for (const l of was?.labels ?? []) this.labels.add(l);
    }
    for (const [id, was] of before) if (!after.has(id)) for (const l of was.labels) this.labels.add(l);
  }

  /** Après validation. Les conversations disparues entre-temps (transaction annulée, fusion) sont ignorées. */
  flush(): void {
    const { bus, db, labels } = this.ctx;
    if (this.labels.size) {
      labels.scheduleRefresh(this.labels);
      this.labels.clear();
    }
    if (this.added.length === 0 && this.reprioritized.size === 0) return;
    const added = this.added;
    const reprioritized = this.reprioritized;
    this.added = [];
    this.reprioritized = new Set();
    const exists = prep(db, 'SELECT 1 FROM conversations WHERE id = ?');
    for (const a of added) if (exists.get(a.id)) bus.emitInternal({ type: 'conversation.label_added', ...a });
    for (const id of reprioritized) if (exists.get(id)) bus.emitInternal({ type: 'conversation.priority_changed', id });
  }

  /**
   * Modification d'organisation (hors arrivée de courrier) : transaction, agrégats, puis événements.
   * `fn` ajoute à `touched` les conversations modifiées. Toute conversation existante doit être déclarée avant d'être
   * modifiée (`watched`, ou `watch` en cours de route) ; les autres sont tenues pour nouvelles.
   */
  mutate<T>(watched: Iterable<Id>, fn: (touched: Touched, watch: (ids: Iterable<Id>) => void) => T): T {
    const { db, pipeline, bus, organizer } = this.ctx;
    const touched = newTouched();
    const result = db.transaction(() => {
      const before = this.snapshot(watched);
      const watch = (ids: Iterable<Id>): void => {
        const missing = [...ids].filter((id) => !before.has(id));
        if (missing.length) for (const [id, state] of this.snapshot(missing)) before.set(id, state);
      };
      const value = fn(touched, watch);
      organizer.recompute([...touched.updated], touched);
      this.record(before, new Set([...before.keys(), ...touched.updated]));
      return value;
    })();
    pipeline.announce(touched);
    if (touched.updated.size) bus.emitInternal({ type: 'conversations.updated', ids: [...touched.updated] });
    this.flush();
    return result;
  }
}
