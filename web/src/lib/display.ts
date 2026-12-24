/**
 * Pilotage de l'affichage des listes par `DisplaySettings`.
 * Logique pure : à partir d'une conversation (ou d'un message) et des réglages,
 * on calcule exactement ce que la ligne doit montrer. Le composant ne fait que dessiner.
 */
import { PRIORITY_NAMES, heatColor } from '@courrier/shared';
import type {
  Account,
  Address,
  ConversationSummary,
  DisplaySettings,
  HeatSettings,
  Id,
  Label,
  MessageSummary,
  Priority,
  SortMode,
} from '@courrier/shared';
import { DATE_GROUP_NAMES, dateGroupOf, displayName, formatListDate, initials, participantNames } from './format';

/** Données d'une ligne, indépendantes de la source (conversation ou message à plat). */
export interface RowSource {
  id: Id;
  /** Conversation à ouvrir. */
  conversationId: Id;
  /** Message à mettre en avant à l'ouverture (mode « messages »). */
  messageId?: Id;
  who: string;
  whoAddress: Address | null;
  title: string;
  snippet: string;
  date: string;
  unreadCount: number;
  messageCount: number;
  hasAttachments: boolean;
  flagged: boolean;
  pinned: boolean;
  muted: boolean;
  hasDraft: boolean;
  /** Le dernier message vient de l'utilisateur. */
  outgoing: boolean;
  effectivePriority: Priority;
  color: string;
  heat: number;
  labelIds: Id[];
  accountIds: Id[];
}

export interface RowContext {
  accounts: Account[];
  labels: Label[];
  heat: HeatSettings;
  now: number;
}

export function conversationRowSource(conv: ConversationSummary): RowSource {
  const names = participantNames(conv.participants);
  return {
    id: conv.id,
    conversationId: conv.id,
    who: names || 'Moi',
    whoAddress: conv.lastDirection === 'in' ? conv.lastFrom : (conv.participants[0] ?? conv.lastFrom),
    title: conv.title,
    snippet: conv.snippet,
    date: conv.lastMessageAt,
    unreadCount: conv.unreadCount,
    messageCount: conv.messageCount,
    hasAttachments: conv.hasAttachments,
    flagged: conv.flagged,
    pinned: conv.pinned,
    muted: conv.muted,
    hasDraft: conv.hasDraft,
    outgoing: conv.lastDirection === 'out',
    effectivePriority: conv.effectivePriority,
    color: conv.effectiveColor,
    heat: conv.heat,
    labelIds: conv.labelIds,
    accountIds: conv.accountIds,
  };
}

/** Ligne d'un message à plat ; la couleur, la chaleur et la priorité viennent de sa conversation. */
export function messageRowSource(
  message: MessageSummary,
  conversation: ConversationSummary | undefined,
  accounts: Account[],
): RowSource {
  const outgoing = message.direction === 'out';
  const who = outgoing ? `À : ${participantNames(message.to) || '(aucun destinataire)'}` : displayName(message.from);
  const account = accounts.find((a) => a.id === message.accountId);
  const labelIds = [...new Set([...(conversation?.labelIds ?? []), ...message.labelIds])];
  return {
    id: message.id,
    conversationId: message.conversationId,
    messageId: message.id,
    who,
    whoAddress: outgoing ? (message.to[0] ?? message.from) : message.from,
    title: message.subject || '(sans objet)',
    snippet: message.snippet,
    date: message.date,
    unreadCount: message.flags.seen ? 0 : 1,
    messageCount: 1,
    hasAttachments: message.hasAttachments,
    flagged: message.flags.flagged,
    pinned: false,
    muted: conversation?.muted ?? false,
    hasDraft: message.flags.draft,
    outgoing,
    effectivePriority: conversation?.effectivePriority ?? 2,
    color: conversation?.effectiveColor ?? account?.color ?? '#64748b',
    heat: conversation?.heat ?? 0,
    labelIds,
    accountIds: [message.accountId],
  };
}

export interface RowChip {
  id: Id;
  name: string;
  color: string;
}

/** Tout ce que la ligne dessine, déjà décidé. */
export interface RowModel {
  id: Id;
  primary: string;
  secondary: string;
  preview: string;
  previewLines: 0 | 1 | 2 | 3;
  dateText: string;
  unread: boolean;
  unreadCount: number;
  messageCount: number;
  avatar: { initials: string } | null;
  color: string;
  colorTarget: DisplaySettings['colorTarget'];
  /** Couleurs des comptes concernés ; vide si le liseré est masqué. */
  accountColors: string[];
  chips: RowChip[];
  extraChips: number;
  /**
   * Place des pastilles : à côté du sujet (sans aperçu), devant l'aperçu (une ligne),
   * ou sur leur propre ligne (aperçu long ou densité aérée). Null s'il n'y en a pas.
   */
  chipsPlace: 'subject' | 'inline' | 'below' | null;
  heat: { value: number; color: string } | null;
  /** Null si la priorité est normale ou si le badge est masqué. */
  priority: { level: Priority; name: string } | null;
  icons: { attachment: boolean; flagged: boolean; pinned: boolean; muted: boolean; draft: boolean; outgoing: boolean };
  density: DisplaySettings['density'];
}

export const MAX_CHIPS = 2;

function chipsPlace(count: number, display: DisplaySettings): RowModel['chipsPlace'] {
  if (count === 0) return null;
  if (display.density === 'comfortable' || display.previewLines > 1) return 'below';
  return display.previewLines === 0 ? 'subject' : 'inline';
}

export function buildRowModel(source: RowSource, display: DisplaySettings, ctx: RowContext): RowModel {
  const chipsAll: RowChip[] = [];
  if (display.showLabelChips) {
    for (const id of source.labelIds) {
      const label = ctx.labels.find((l) => l.id === id);
      if (label) chipsAll.push({ id, name: label.name, color: label.effectiveColor });
    }
  }
  const accountColors: string[] = [];
  if (display.showAccountStripe) {
    for (const id of source.accountIds) {
      const account = ctx.accounts.find((a) => a.id === id);
      if (account) accountColors.push(account.color);
    }
  }
  const place = chipsPlace(chipsAll.length, display);
  // À côté du sujet la place manque : une seule pastille, le reste est compté.
  const maxChips = place === 'subject' ? 1 : MAX_CHIPS;
  const showPriority = display.showPriorityBadge && source.effectivePriority !== 2;
  return {
    id: source.id,
    primary: display.senderFirst ? source.who : source.title,
    secondary: display.senderFirst ? source.title : source.who,
    preview: display.previewLines > 0 ? source.snippet : '',
    previewLines: display.previewLines,
    dateText: formatListDate(source.date, display.dateFormat, ctx.now),
    unread: source.unreadCount > 0,
    unreadCount: source.unreadCount,
    messageCount: source.messageCount,
    avatar: display.showAvatars ? { initials: initials(source.whoAddress) } : null,
    color: source.color,
    colorTarget: display.colorTarget,
    accountColors,
    chips: chipsAll.slice(0, maxChips),
    extraChips: Math.max(0, chipsAll.length - maxChips),
    chipsPlace: place,
    heat: display.showHeatBar ? { value: Math.round(source.heat), color: heatColor(source.heat, ctx.heat) } : null,
    priority: showPriority ? { level: source.effectivePriority, name: PRIORITY_NAMES[source.effectivePriority] } : null,
    icons: {
      attachment: display.showAttachmentIcon && source.hasAttachments,
      flagged: source.flagged,
      pinned: source.pinned,
      muted: source.muted,
      draft: source.hasDraft,
      // À plat, « À : … » le dit déjà.
      outgoing: source.outgoing && !source.messageId,
    },
    density: display.density,
  };
}

export interface RowGroup<T> {
  key: string;
  /** Intertitre ; null = pas d'intertitre. */
  title: string | null;
  items: T[];
}

/** Paliers de chaleur pour les intertitres du tri par chaleur. */
export function heatBand(heat: number): 'hot' | 'warm' | 'cold' {
  if (heat >= 60) return 'hot';
  if (heat >= 30) return 'warm';
  return 'cold';
}

const HEAT_BAND_NAMES = { hot: 'Chaud', warm: 'Tiède', cold: 'Froid' } as const;

/**
 * Découpe une liste déjà triée en groupes à intertitres. Le regroupement suit le tri :
 * par date, par priorité ou par palier de chaleur. Les épinglées forment toujours le premier groupe.
 */
export function groupRows<T extends Pick<RowSource, 'date' | 'pinned' | 'effectivePriority' | 'heat'>>(
  items: T[],
  options: { enabled: boolean; sort: SortMode; now: number },
): RowGroup<T>[] {
  if (!options.enabled) return [{ key: 'all', title: null, items }];
  const groups: RowGroup<T>[] = [];
  for (const item of items) {
    let key: string;
    let title: string;
    if (item.pinned) {
      key = 'pinned';
      title = 'Épinglées';
    } else if (options.sort === 'date') {
      const g = dateGroupOf(item.date, options.now);
      key = g;
      title = DATE_GROUP_NAMES[g];
    } else if (options.sort === 'priority') {
      key = `p${item.effectivePriority}`;
      title = `Priorité ${PRIORITY_NAMES[item.effectivePriority].toLowerCase()}`;
    } else {
      const band = heatBand(item.heat);
      key = band;
      title = HEAT_BAND_NAMES[band];
    }
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.items.push(item);
    else groups.push({ key, title, items: [item] });
  }
  return groups;
}

/** Libellés français des réglages à choix, partagés par l'écran de réglages et les menus. */
export const SORT_NAMES: Record<SortMode, string> = { heat: 'Chaleur', priority: 'Priorité', date: 'Date' };

export const SWIPE_ACTION_NAMES: Record<DisplaySettings['swipeLeft'], string> = {
  none: 'Rien',
  archive: 'Archiver',
  trash: 'Mettre à la corbeille',
  toggleRead: 'Lu / non lu',
  flag: 'Suivre',
  label: 'Libeller',
  priority: 'Changer la priorité',
};
