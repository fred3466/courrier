import type { NotifyPolicy, Priority, RowColors, Settings } from './types';

export const PRIORITY_NAMES: Record<Priority, string> = {
  0: 'Muette',
  1: 'Basse',
  2: 'Normale',
  3: 'Haute',
  4: 'Urgente',
};

/** Palette proposée pour les comptes, libellés et conversations. */
export const PALETTE: string[] = [
  '#2563eb',
  '#0891b2',
  '#059669',
  '#65a30d',
  '#ca8a04',
  '#ea580c',
  '#dc2626',
  '#db2777',
  '#9333ea',
  '#6366f1',
  '#475569',
  '#92400e',
];

const policy = (p: Partial<NotifyPolicy>): NotifyPolicy => ({
  enabled: true,
  sound: false,
  urgency: 'normal',
  persistent: false,
  bypassQuietHours: false,
  ...p,
});

const themeRow = () => ({ subject: null, bold: null, background: null });
/** Aucune couleur imposée : les lignes suivent le thème. */
export const THEME_ROW_COLORS: RowColors = {
  light: { unread: themeRow(), read: themeRow() },
  dark: { unread: themeRow(), read: themeRow() },
};

export const DEFAULT_SETTINGS: Settings = {
  display: {
    theme: 'system',
    density: 'normal',
    fontScale: 1,
    previewLines: 1,
    showAvatars: true,
    showAccountStripe: true,
    showLabelChips: true,
    showHeatBar: true,
    showPriorityBadge: true,
    showAttachmentIcon: true,
    senderFirst: true,
    groupByDate: false,
    colorTarget: 'stripe',
    dateFormat: 'relative',
    defaultSort: 'heat',
    inboxMode: 'conversations',
    swipeLeft: 'archive',
    swipeRight: 'toggleRead',
    previewHeight: 'content',
    senderFormat: 'name',
    boldWho: true,
    textScale: { subject: 1, who: 1, preview: 1 },
    accountTab: 'none',
    sizePlace: 'none',
    datePlace: 'line',
    starPlace: 'icons',
    chipsPlace: 'auto',
    attachmentPlace: 'line',
    priorityPlace: 'date',
    showMessageCount: true,
    showUnreadCount: true,
    colorSource: 'conversation',
    cornerMarker: 'none',
    rowColors: THEME_ROW_COLORS,
    presetId: 'courrier',
    presets: [],
  },
  heat: {
    recencyWeight: 0.4,
    unreadWeight: 0.2,
    viewsWeight: 0.25,
    priorityWeight: 0.15,
    recencyHalfLifeHours: 48,
    viewsHalfLifeDays: 7,
    coldColor: '#64748b',
    warmColor: '#f59e0b',
    hotColor: '#dc2626',
  },
  notifications: {
    byPriority: [
      policy({ enabled: false, urgency: 'low' }),
      policy({ enabled: false, urgency: 'low' }),
      policy({ sound: false, urgency: 'normal' }),
      policy({ sound: true, urgency: 'high' }),
      policy({ sound: true, urgency: 'high', persistent: true, bypassQuietHours: true }),
    ],
    quietHours: { enabled: true, start: '22:00', end: '07:00' },
    onlyInbox: true,
  },
  sync: {
    pollMinutes: 5,
    defaultSyncDays: 90,
    remoteImages: 'ask',
  },
};

/** Fusion profonde d'un correctif partiel dans des réglages complets (tableaux remplacés en bloc). */
export function mergeSettings<T>(base: T, patch: unknown): T {
  if (patch === undefined) return base;
  if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) return patch as T;
  if (base === null || typeof base !== 'object' || Array.isArray(base)) return patch as T;
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(patch as Record<string, unknown>)) {
    out[k] = mergeSettings((base as Record<string, unknown>)[k], v);
  }
  return out as T;
}
