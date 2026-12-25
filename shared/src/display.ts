/** Présentation des listes : préréglages intégrés, comparaison, validation. */
import { DEFAULT_SETTINGS } from './defaults';
import type { DisplayLook, DisplayPreset, DisplaySettings, RowLine } from './types';

export const ROW_LINES: RowLine[] = ['subject', 'who', 'preview'];

/** Valeurs admises des réglages de présentation à choix. */
export const LOOK_CHOICES = {
  density: ['compact', 'normal', 'comfortable'],
  previewLines: [0, 1, 2, 3],
  previewHeight: ['content', 'fixed'],
  senderFormat: ['name', 'nameAddress', 'address'],
  accountTab: ['none', 'name', 'address', 'addressFolder'],
  sizePlace: ['none', 'tab', 'column'],
  datePlace: ['none', 'line', 'column'],
  dateFormat: ['relative', 'absolute', 'absoluteTime'],
  starPlace: ['none', 'icons', 'column'],
  chipsPlace: ['auto', 'line', 'below'],
  attachmentPlace: ['line', 'date'],
  priorityPlace: ['date', 'start'],
  colorTarget: ['none', 'stripe', 'background', 'dot'],
  colorSource: ['conversation', 'heat', 'account'],
  cornerMarker: ['none', 'conversation', 'heat', 'priority', 'unread'],
} as const;

const LOOK_FLAGS = [
  'boldWho', 'showAvatars', 'showAccountStripe', 'showLabelChips', 'showAttachmentIcon', 'showPriorityBadge', 'showMessageCount', 'showUnreadCount', 'showHeatBar',
] as const;

export const LOOK_KEYS = [...Object.keys(LOOK_CHOICES), ...LOOK_FLAGS, 'lineOrder', 'textScale', 'rowColors'] as Array<keyof DisplayLook>;

export const TEXT_SCALE_RANGE = { min: 0.7, max: 1.5 };
export const MAX_PRESETS = 30;
export const MAX_PRESET_NAME = 40;

function isOrder(value: unknown): value is RowLine[] {
  return Array.isArray(value) && value.length === ROW_LINES.length && ROW_LINES.every((l) => value.includes(l));
}

/** Ordre des lignes effectif ; les réglages d'avant `lineOrder` ne connaissent que `senderFirst`. */
export function lineOrderOf(display: Pick<DisplaySettings, 'lineOrder' | 'senderFirst'>): RowLine[] {
  if (isOrder(display.lineOrder)) return display.lineOrder;
  return display.senderFirst ? ['who', 'subject', 'preview'] : ['subject', 'who', 'preview'];
}

/** La présentation seule, extraite de réglages complets. */
export function lookOf(display: DisplaySettings): DisplayLook {
  const source: DisplaySettings = { ...DEFAULT_SETTINGS.display, ...display };
  const out = Object.fromEntries(LOOK_KEYS.map((k) => [k, source[k]])) as unknown as DisplayLook;
  return structuredClone({ ...out, lineOrder: lineOrderOf(source) });
}

/** Correctif de réglages qui applique une présentation. */
export function lookPatch(look: Partial<DisplayLook>, presetId?: string): Partial<DisplaySettings> {
  const full = lookOf({ ...COURRIER_DISPLAY, ...look });
  return { ...full, senderFirst: full.lineOrder.indexOf('who') < full.lineOrder.indexOf('subject'), ...(presetId ? { presetId } : {}) };
}

function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  const [x, y] = [a as Record<string, unknown>, b as Record<string, unknown>];
  const keys = Object.keys(x);
  return keys.length === Object.keys(y).length && keys.every((k) => same(x[k], y[k]));
}

export function sameLook(a: DisplayLook, b: DisplayLook): boolean {
  return LOOK_KEYS.every((k) => same(a[k], b[k]));
}

// ───────────────────────────── Préréglages intégrés ─────────────────────────────

const COURRIER_DISPLAY: DisplaySettings = { ...DEFAULT_SETTINGS.display, lineOrder: ['who', 'subject', 'preview'] };
const COURRIER = lookOf(COURRIER_DISPLAY);

export const BUILTIN_PRESETS: DisplayPreset[] = [
  { id: 'courrier', name: 'Courrier', look: COURRIER },
  {
    id: 'classic',
    name: 'Classique',
    look: {
      ...COURRIER,
      density: 'compact',
      lineOrder: ['subject', 'who', 'preview'],
      previewLines: 3,
      senderFormat: 'nameAddress',
      boldWho: false,
      textScale: { subject: 0.85, who: 0.9, preview: 0.8 },
      showAvatars: false,
      showAccountStripe: false,
      accountTab: 'addressFolder',
      sizePlace: 'tab',
      datePlace: 'column',
      dateFormat: 'absolute',
      starPlace: 'column',
      showLabelChips: false,
      showPriorityBadge: false,
      showUnreadCount: false,
      showHeatBar: false,
      colorTarget: 'none',
      rowColors: {
        light: {
          unread: { subject: '#0a7a1c', bold: true, background: '#ffffff' },
          read: { subject: '#18212d', bold: false, background: '#e9ebee' },
        },
        dark: {
          unread: { subject: '#00ff00', bold: true, background: '#212121' },
          read: { subject: '#ffffff', bold: false, background: '#303030' },
        },
      },
    },
  },
  {
    id: 'compact',
    name: 'Compact',
    look: {
      ...COURRIER,
      density: 'compact',
      previewLines: 0,
      textScale: { subject: 0.95, who: 0.95, preview: 1 },
      showAvatars: false,
      showHeatBar: false,
    },
  },
];

export function findPreset(display: Pick<DisplaySettings, 'presetId' | 'presets'>): DisplayPreset | undefined {
  return [...BUILTIN_PRESETS, ...(display.presets ?? [])].find((p) => p.id === display.presetId);
}

// ───────────────────────────── Validation ─────────────────────────────

const HEX = /^#[0-9a-f]{6}$/i;
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function lookErrors(look: Record<string, unknown>): string[] {
  const bad: string[] = [];
  for (const [key, choices] of Object.entries(LOOK_CHOICES)) if (!(choices as readonly unknown[]).includes(look[key])) bad.push(key);
  for (const key of LOOK_FLAGS) if (typeof look[key] !== 'boolean') bad.push(key);
  if (look.lineOrder !== undefined && !isOrder(look.lineOrder)) bad.push('lineOrder');
  const scale = look.textScale;
  const okScale = (v: unknown) => typeof v === 'number' && v >= TEXT_SCALE_RANGE.min && v <= TEXT_SCALE_RANGE.max;
  if (!isObject(scale) || !ROW_LINES.every((l) => okScale(scale[l]))) bad.push('textScale');
  const okState = (v: unknown) =>
    isObject(v) &&
    [v.subject, v.background].every((c) => c === null || (typeof c === 'string' && HEX.test(c))) &&
    (v.bold === null || typeof v.bold === 'boolean');
  const colors = look.rowColors;
  const okTheme = (v: unknown) => isObject(v) && okState(v.unread) && okState(v.read);
  if (!isObject(colors) || !okTheme(colors.light) || !okTheme(colors.dark)) bad.push('rowColors');
  return bad;
}

/** Champs de présentation invalides (noms de clés) ; vide si tout est bon. */
export function displayErrors(display: DisplaySettings): string[] {
  const bad = lookErrors(display as unknown as Record<string, unknown>);
  const presets: unknown = display.presets;
  const okPreset = (p: unknown) =>
    isObject(p) &&
    typeof p.id === 'string' && p.id !== '' && p.id.length <= 60 &&
    typeof p.name === 'string' && p.name.trim() !== '' && p.name.length <= MAX_PRESET_NAME &&
    isObject(p.look) && lookErrors(p.look).length === 0;
  if (!Array.isArray(presets) || presets.length > MAX_PRESETS || !presets.every(okPreset)) bad.push('presets');
  if (typeof display.presetId !== 'string' || display.presetId.length > 60) bad.push('presetId');
  return bad;
}
