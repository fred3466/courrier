import type { Id } from '@courrier/shared';

/** Conversations touchées par un traitement ; sert à émettre les événements après validation. */
export interface Touched {
  /** À recalculer / rediffuser. */
  updated: Set<Id>;
  /** Supprimées (vides ou fusionnées dans une autre). */
  removed: Set<Id>;
}

export function newTouched(): Touched {
  return { updated: new Set(), removed: new Set() };
}

export interface IngestOptions {
  /** Synchro initiale d'un compte (ou d'un dossier) : ni notification, ni événement par message. */
  initialSync: boolean;
}

/**
 * 'flags' : lu, suivi, répondu ; 'moved' : changement de dossier ; 'text' : extrait ou corps désormais connu
 * (règles sur le contenu, index plein texte).
 */
export type ChangeReason = 'flags' | 'moved' | 'text';

/**
 * Couture entre le moteur de courrier (`mail/`) et l'organisation (ARCHITECTURE §6 et §7).
 * Les trois méthodes sont appelées DANS la transaction SQLite : elles sont synchrones, ne publient
 * rien elles-mêmes et renvoient les conversations touchées.
 */
export interface Organizer {
  /** Messages tout juste insérés (sans conversation) : attribue les fils, met à jour les agrégats. */
  onMessagesIngested(messageIds: Id[], options: IngestOptions): Touched;
  /** Messages modifiés (drapeaux, dossier, texte). */
  onMessagesChanged(messageIds: Id[], reason: ChangeReason): Touched;
  /** Des messages de ces conversations ont été supprimés de la base. */
  onMessagesRemoved(conversationIds: Id[]): Touched;
}

/**
 * Étape 1 du §6 : propose une conversation pour un message, avant le regroupement par en-têtes
 * (règles de cible `conversation`). Renvoie null pour laisser la suite décider.
 */
export type ConversationResolver = (messageId: Id) => Id | null;

/**
 * Étape ajoutée après l'attribution des conversations, dans la même transaction
 * (règles, libellés, index plein texte…). Peut compléter `touched`.
 */
export type OrganizerStep = (
  event:
    | { type: 'ingested'; messageIds: Id[]; options: IngestOptions }
    | { type: 'changed'; messageIds: Id[]; reason: ChangeReason }
    | { type: 'removed'; conversationIds: Id[] },
  touched: Touched,
) => void;
