/**
 * Chaleur, priorité effective, couleurs et tri.
 * Logique pure : mêmes résultats côté serveur et côté démo.
 */
import type {
  ColorMode,
  ConversationSummary,
  HeatSettings,
  NotificationSettings,
  NotifyOverride,
  NotifyPolicy,
  Priority,
  SortMode,
} from './types';

export const HOUR_MS = 3_600_000;
export const DAY_MS = 24 * HOUR_MS;

/** Décroissance exponentielle : la valeur est divisée par deux à chaque demi-vie. */
export function decay(value: number, elapsedMs: number, halfLifeMs: number): number {
  if (!(halfLifeMs > 0)) return value;
  return value * Math.pow(0.5, Math.max(0, elapsedMs) / halfLifeMs);
}

export interface ViewScore {
  score: number;
  at: number | null;
}

/** Enregistre une consultation : ancien score décru + 1. */
export function bumpViewScore(prev: ViewScore, now: number, halfLifeMs: number): ViewScore {
  const current = prev.at === null ? 0 : decay(prev.score, now - prev.at, halfLifeMs);
  return { score: current + 1, at: now };
}

export interface HeatInput {
  /** Dernier message reçu (ms) ; à défaut on prend le dernier message. */
  lastIncomingAt?: number | null;
  lastMessageAt?: number | null;
  unreadCount: number;
  viewScore: number;
  viewScoreAt?: number | null;
  /** Priorité effective. */
  priority: Priority;
}

/** Détail du calcul, pour l'afficher à l'utilisateur (« pourquoi est-ce chaud ? »). */
export interface HeatBreakdown {
  heat: number;
  recency: number;
  unread: number;
  views: number;
  priority: number;
}

export function computeHeatBreakdown(input: HeatInput, s: HeatSettings, now: number): HeatBreakdown {
  const ref = input.lastIncomingAt ?? input.lastMessageAt ?? null;
  const recency = ref === null ? 0 : decay(1, now - ref, s.recencyHalfLifeHours * HOUR_MS);
  // Le non-lu compte surtout quand il est récent : un vieux non-lu ne reste pas brûlant.
  const unreadRaw = 1 - Math.pow(0.5, Math.max(0, input.unreadCount));
  const unread = unreadRaw * (0.25 + 0.75 * recency);
  const viewsNow =
    input.viewScoreAt === null || input.viewScoreAt === undefined
      ? 0
      : decay(input.viewScore, now - input.viewScoreAt, s.viewsHalfLifeDays * DAY_MS);
  const views = 1 - Math.exp(-viewsNow / 3);
  const priority = input.priority / 4;
  const wR = Math.max(0, s.recencyWeight);
  const wU = Math.max(0, s.unreadWeight);
  const wV = Math.max(0, s.viewsWeight);
  const wP = Math.max(0, s.priorityWeight);
  const sum = wR + wU + wV + wP || 1;
  let heat = (100 * (wR * recency + wU * unread + wV * views + wP * priority)) / sum;
  // Une conversation muette (priorité 0) reste froide quoi qu'il arrive.
  if (input.priority === 0) heat *= 0.25;
  heat = Math.round(Math.min(100, Math.max(0, heat)) * 10) / 10;
  return { heat, recency, unread, views, priority };
}

/** Score de chaleur de 0 à 100. */
export function computeHeat(input: HeatInput, s: HeatSettings, now: number): number {
  return computeHeatBreakdown(input, s, now).heat;
}

/** Chaleur d'un libellé : moyenne de ses 3 conversations les plus chaudes, relevée par ses consultations. */
export function computeLabelHeat(
  conversationHeats: number[],
  views: ViewScore,
  s: HeatSettings,
  now: number,
): number {
  const top = [...conversationHeats].sort((a, b) => b - a).slice(0, 3);
  const base = top.length ? top.reduce((x, y) => x + y, 0) / top.length : 0;
  const viewsNow = views.at === null ? 0 : decay(views.score, now - views.at, s.viewsHalfLifeDays * DAY_MS);
  const v = 1 - Math.exp(-viewsNow / 3);
  const heat = 0.8 * base + 0.2 * 100 * v;
  return Math.round(Math.min(100, Math.max(0, heat)) * 10) / 10;
}

// ───────────────────────────── Couleurs ─────────────────────────────

function hexToRgb(hex: string): [number, number, number] {
  let h = hex.trim().replace(/^#/, '');
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  const n = parseInt(h.slice(0, 6), 16);
  if (Number.isNaN(n)) return [128, 128, 128];
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function rgbToHex(r: number, g: number, b: number): string {
  const c = (v: number) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0');
  return `#${c(r)}${c(g)}${c(b)}`;
}

export function mixColors(a: string, b: string, t: number): string {
  const [r1, g1, b1] = hexToRgb(a);
  const [r2, g2, b2] = hexToRgb(b);
  const k = Math.min(1, Math.max(0, t));
  return rgbToHex(r1 + (r2 - r1) * k, g1 + (g2 - g1) * k, b1 + (b2 - b1) * k);
}

/** Couleur automatique : froid → tiède (50) → chaud (100). */
export function heatColor(heat: number, s: Pick<HeatSettings, 'coldColor' | 'warmColor' | 'hotColor'>): string {
  const h = Math.min(100, Math.max(0, heat));
  return h <= 50 ? mixColors(s.coldColor, s.warmColor, h / 50) : mixColors(s.warmColor, s.hotColor, (h - 50) / 50);
}

/** Noir ou blanc, selon ce qui se lit le mieux sur la couleur donnée. */
export function readableTextColor(background: string): '#000000' | '#ffffff' {
  const [r, g, b] = hexToRgb(background);
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return lum > 0.6 ? '#000000' : '#ffffff';
}

// ───────────────────────────── Priorité et couleur effectives ─────────────────────────────

/** Priorité explicite, sinon la plus haute des libellés, sinon normale (2). */
export function effectivePriority(explicit: Priority | null | undefined, labelPriorities: Priority[]): Priority {
  if (explicit !== null && explicit !== undefined) return explicit;
  if (labelPriorities.length === 0) return 2;
  return Math.max(...labelPriorities) as Priority;
}

export interface LabelColorInfo {
  effectiveColor: string;
  priority: Priority;
  position: number;
}

/** Libellé principal d'une conversation : le plus prioritaire, puis le premier dans l'ordre choisi. */
export function primaryLabel<T extends LabelColorInfo>(labels: T[]): T | undefined {
  return [...labels].sort((a, b) => b.priority - a.priority || a.position - b.position)[0];
}

export function resolveConversationColor(args: {
  colorMode: ColorMode;
  color: string | null;
  heat: number;
  labels: LabelColorInfo[];
  accountColor: string;
  heatSettings: HeatSettings;
}): string {
  if (args.colorMode === 'manual' && args.color) return args.color;
  if (args.colorMode === 'auto') return heatColor(args.heat, args.heatSettings);
  return primaryLabel(args.labels)?.effectiveColor ?? args.accountColor;
}

export function resolveLabelColor(args: {
  colorMode: 'manual' | 'auto';
  color: string;
  heat: number;
  heatSettings: HeatSettings;
}): string {
  return args.colorMode === 'auto' ? heatColor(args.heat, args.heatSettings) : args.color;
}

// ───────────────────────────── Tri ─────────────────────────────

type Sortable = Pick<ConversationSummary, 'pinned' | 'heat' | 'effectivePriority' | 'lastMessageAt' | 'id'>;

/** Comparateur de liste : épinglées d'abord, puis selon le mode choisi. */
export function compareConversations(a: Sortable, b: Sortable, sort: SortMode): number {
  if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
  const byDate = b.lastMessageAt.localeCompare(a.lastMessageAt);
  let d = 0;
  if (sort === 'heat') d = b.heat - a.heat;
  else if (sort === 'priority') d = b.effectivePriority - a.effectivePriority;
  return d || byDate || a.id.localeCompare(b.id);
}

// ───────────────────────────── Notifications ─────────────────────────────

function minutesOf(hhmm: string): number {
  const [h, m] = hhmm.split(':').map((x) => parseInt(x, 10));
  return ((h ?? 0) % 24) * 60 + ((m ?? 0) % 60);
}

/** Vrai si l'heure locale donnée tombe dans la plage de silence (gère le passage de minuit). */
export function inQuietHours(q: { enabled: boolean; start: string; end: string }, localMinutes: number): boolean {
  if (!q.enabled) return false;
  const s = minutesOf(q.start);
  const e = minutesOf(q.end);
  if (s === e) return false;
  return s < e ? localMinutes >= s && localMinutes < e : localMinutes >= s || localMinutes < e;
}

/**
 * Décide si un message entrant doit notifier, et comment.
 * La politique vient de la priorité effective ; les surcharges des libellés s'y appliquent
 * (du moins prioritaire au plus prioritaire) ; les heures de silence coupent tout
 * sauf ce qui a le droit de les traverser.
 */
export function resolveNotification(args: {
  priority: Priority;
  labelOverrides: Array<{ priority: Priority; notify: NotifyOverride | null }>;
  muted: boolean;
  settings: NotificationSettings;
  /** Minutes écoulées depuis minuit, heure locale. */
  localMinutes: number;
}): { notify: boolean; policy: NotifyPolicy; reason?: 'muted' | 'disabled' | 'quiet-hours' } {
  let policy: NotifyPolicy = { ...args.settings.byPriority[args.priority] };
  const overrides = [...args.labelOverrides].sort((a, b) => a.priority - b.priority);
  for (const o of overrides) if (o.notify) policy = { ...policy, ...o.notify };
  if (args.muted) return { notify: false, policy, reason: 'muted' };
  if (!policy.enabled) return { notify: false, policy, reason: 'disabled' };
  if (inQuietHours(args.settings.quietHours, args.localMinutes) && !policy.bypassQuietHours) {
    return { notify: false, policy, reason: 'quiet-hours' };
  }
  return { notify: true, policy };
}
