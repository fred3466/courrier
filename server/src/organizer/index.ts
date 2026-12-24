import type { Id } from '@courrier/shared';
import type { AppContext } from '../context';
import { prep } from '../db/index';
import { recomputeConversations } from './aggregates';
import { assignConversation } from './threads';
import { newTouched, type ChangeReason, type ConversationResolver, type IngestOptions, type Organizer, type OrganizerStep, type Touched } from './types';

export * from './types';

/**
 * Implémentation de base : fils par en-têtes et agrégats.
 * Pour l'enrichir sans la modifier : `addResolver` (règles de cible conversation) et `addStep`
 * (règles, libellés, index plein texte), exécutés dans la même transaction.
 */
export class ThreadOrganizer implements Organizer {
  private readonly resolvers: ConversationResolver[] = [];
  private readonly steps: OrganizerStep[] = [];

  constructor(private readonly ctx: AppContext) {}

  addResolver(resolver: ConversationResolver): void {
    this.resolvers.push(resolver);
  }

  addStep(step: OrganizerStep): void {
    this.steps.push(step);
  }

  onMessagesIngested(messageIds: Id[], options: IngestOptions): Touched {
    const touched = newTouched();
    const self = this.ctx.accounts.selfAddresses();
    for (const id of messageIds) assignConversation(this.ctx.db, id, self, this.resolvers, touched);
    recomputeConversations(this.ctx.db, [...touched.updated], self, touched);
    for (const step of this.steps) step({ type: 'ingested', messageIds, options }, touched);
    return touched;
  }

  onMessagesChanged(messageIds: Id[], reason: ChangeReason): Touched {
    const touched = newTouched();
    this.recompute(this.conversationsOf(messageIds), touched);
    for (const step of this.steps) step({ type: 'changed', messageIds, reason }, touched);
    return touched;
  }

  onMessagesRemoved(conversationIds: Id[]): Touched {
    const touched = newTouched();
    this.recompute(conversationIds, touched);
    for (const step of this.steps) step({ type: 'removed', conversationIds }, touched);
    return touched;
  }

  /** Recalcule les agrégats de ces conversations (après une fusion, un déplacement manuel…). */
  recompute(conversationIds: Iterable<Id>, touched: Touched = newTouched()): Touched {
    recomputeConversations(this.ctx.db, conversationIds, this.ctx.accounts.selfAddresses(), touched);
    return touched;
  }

  private conversationsOf(messageIds: Id[]): Set<Id> {
    const get = prep(this.ctx.db, 'SELECT conversation_id AS id FROM messages WHERE id = ?');
    const out = new Set<Id>();
    for (const id of messageIds) {
      const row = get.get(id) as { id: Id | null } | undefined;
      if (row?.id) out.add(row.id);
    }
    return out;
  }
}
