/**
 * « Pourquoi est-ce chaud ? » : détail de la chaleur d'une conversation,
 * calculé avec `computeHeatBreakdown` de shared/ (jamais réécrit ici).
 */
import { PRIORITY_NAMES, computeHeatBreakdown } from '@courrier/shared';
import type { HeatSettings, Priority } from '@courrier/shared';
import { formatAgo, plural } from './format';

export type HeatPartKey = 'recency' | 'unread' | 'views' | 'priority';

export interface HeatPart {
  key: HeatPartKey;
  label: string;
  detail: string;
  /** Valeur du critère, de 0 à 1. */
  value: number;
  /** Points apportés au score (leur somme fait la chaleur). */
  points: number;
}

export interface HeatExplanation {
  heat: number;
  parts: HeatPart[];
  /** Priorité muette : le score est divisé par quatre. */
  muted: boolean;
}

export interface HeatFacts {
  heat: number;
  lastIncomingAt?: string;
  lastMessageAt: string;
  unreadCount: number;
  effectivePriority: Priority;
  /** Fournis par le serveur s'il les expose ; sinon la part des consultations est déduite du score. */
  viewScore?: number;
  viewScoreAt?: string | null;
}

const clamp01 = (x: number): number => Math.min(1, Math.max(0, x));

export function explainHeat(facts: HeatFacts, s: HeatSettings, now: number): HeatExplanation {
  const lastIncomingAt = facts.lastIncomingAt ? Date.parse(facts.lastIncomingAt) : null;
  const known = facts.viewScore !== undefined;
  const b = computeHeatBreakdown(
    {
      lastIncomingAt,
      lastMessageAt: Date.parse(facts.lastMessageAt),
      unreadCount: facts.unreadCount,
      viewScore: facts.viewScore ?? 0,
      viewScoreAt: facts.viewScoreAt ? Date.parse(facts.viewScoreAt) : null,
      priority: facts.effectivePriority,
    },
    s,
    now,
  );
  const wR = Math.max(0, s.recencyWeight);
  const wU = Math.max(0, s.unreadWeight);
  const wV = Math.max(0, s.viewsWeight);
  const wP = Math.max(0, s.priorityWeight);
  const sum = wR + wU + wV + wP || 1;
  const muted = facts.effectivePriority === 0;
  const factor = muted ? 0.25 : 1;
  let views = b.views;
  if (!known) {
    // Le serveur ne donne pas le score de consultation : on le déduit de la chaleur qu'il a calculée.
    const target = (facts.heat / (100 * factor)) * sum;
    views = wV > 0 ? clamp01((target - wR * b.recency - wU * b.unread - wP * b.priority) / wV) : 0;
  }
  const points = (weight: number, value: number): number => Math.round(((100 * factor * weight * value) / sum) * 10) / 10;
  const viewsDetail = views >= 0.6 ? 'Consultée très souvent ces derniers jours' : views >= 0.25 ? 'Consultée régulièrement' : views > 0.02 ? 'Consultée de temps en temps' : 'Pas consultée récemment';
  return {
    heat: known ? b.heat : facts.heat,
    muted,
    parts: [
      {
        key: 'recency',
        label: 'Fraîcheur',
        detail: `Dernier message ${facts.lastIncomingAt ? 'reçu' : 'échangé'} ${formatAgo(facts.lastIncomingAt ?? facts.lastMessageAt, now)}`,
        value: b.recency,
        points: points(wR, b.recency),
      },
      {
        key: 'unread',
        label: 'Non-lus',
        detail: facts.unreadCount > 0 ? plural(facts.unreadCount, 'message non lu', 'messages non lus') : 'Tout est lu',
        value: b.unread,
        points: points(wU, b.unread),
      },
      { key: 'views', label: 'Consultations', detail: viewsDetail, value: views, points: points(wV, views) },
      {
        key: 'priority',
        label: 'Priorité',
        detail: `Priorité ${PRIORITY_NAMES[facts.effectivePriority].toLowerCase()}`,
        value: b.priority,
        points: points(wP, b.priority),
      },
    ],
  };
}
