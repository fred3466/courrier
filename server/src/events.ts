import type { Id, ServerEvent } from '@courrier/shared';
import type { ChangeReason } from './organizer/types';

/**
 * Événements internes, pour les modules qui réagissent au courrier
 * (notifications, webhooks, règles…). Émis après validation de la transaction.
 */
export type InternalEvent =
  | { type: 'messages.ingested'; accountId: Id; messageIds: Id[]; conversationIds: Id[]; initialSync: boolean }
  | { type: 'messages.changed'; messageIds: Id[]; conversationIds: Id[]; reason: ChangeReason }
  | { type: 'conversations.removed'; ids: Id[] }
  /** Conversations modifiées par l'utilisateur ou par une règle (réglages, libellés, regroupement), hors courrier. */
  | { type: 'conversations.updated'; ids: Id[] }
  /** Un libellé est apparu parmi les libellés effectifs d'une conversation. */
  | { type: 'conversation.label_added'; id: Id; labelId: Id }
  /** La priorité effective d'une conversation a changé. */
  | { type: 'conversation.priority_changed'; id: Id }
  /** Libellé créé ou modifié (pas ses compteurs). */
  | { type: 'label.updated'; id: Id }
  | { type: 'message.sent'; accountId: Id; draftId: Id; internetMessageId: string; messageId?: Id }
  | { type: 'account.created'; accountId: Id }
  | { type: 'account.removed'; accountId: Id };

type Listener<T> = (event: T) => void;

/** Bus d'événements : `publish` alimente le flux SSE, `emitInternal` les modules du serveur. */
export class EventBus {
  private readonly serverListeners = new Set<Listener<ServerEvent>>();
  private readonly internalListeners = new Set<Listener<InternalEvent>>();

  constructor(private readonly onError: (err: unknown) => void = () => {}) {}

  publish(event: ServerEvent): void {
    for (const l of this.serverListeners) {
      try {
        l(event);
      } catch (err) {
        this.onError(err);
      }
    }
  }

  subscribe(listener: Listener<ServerEvent>): () => void {
    this.serverListeners.add(listener);
    return () => this.serverListeners.delete(listener);
  }

  emitInternal(event: InternalEvent): void {
    for (const l of this.internalListeners) {
      try {
        l(event);
      } catch (err) {
        this.onError(err);
      }
    }
  }

  onInternal(listener: Listener<InternalEvent>): () => void {
    this.internalListeners.add(listener);
    return () => this.internalListeners.delete(listener);
  }
}
