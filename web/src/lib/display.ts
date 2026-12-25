/**
 * Pilotage de l'affichage des listes par `DisplaySettings`.
 * Logique pure : à partir d'une conversation (ou d'un message) et des réglages,
 * on calcule exactement ce que la ligne doit montrer. Le composant ne fait que dessiner.
 */
import { DEFAULT_SETTINGS, PRIORITY_NAMES, heatColor, lineOrderOf } from '@courrier/shared';
import type {
  Account,
  Address,
  ConversationSummary,
  DisplaySettings,
  FolderRole,
  HeatSettings,
  Id,
  Label,
  MessageSummary,
  Priority,
  RowLine,
  SortMode,
} from '@courrier/shared';
import { THEME_ROW, contrast, inksOn } from './contrast';
import type { RowState, ThemeName } from './contrast';
import { DATE_GROUP_NAMES, dateGroupOf, displayName, formatAddress, formatListDate, formatSize, frenchSpaces, initials, participantNames } from './format';

/** Données d'une ligne, indépendantes de la source (conversation ou message à plat). */
export interface RowSource {
  id: Id;
  /** Conversation à ouvrir. */
  conversationId: Id;
  /** Message à mettre en avant à l'ouverture (mode « messages »). */
  messageId?: Id;
  who: string;
  /** Interlocuteurs, le principal d'abord, pour les formats avec adresse. */
  whoList: Address[];
  /** « À : » pour un envoi à plat. */
  whoPrefix: string;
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
  /** Octets du (dernier) message. */
  size?: number;
  folder?: { accountId: Id; role: FolderRole; name: string };
}

export interface RowContext {
  accounts: Account[];
  labels: Label[];
  heat: HeatSettings;
  now: number;
  /** Thème affiché, pour les couleurs de lignes ; clair à défaut. */
  theme?: ThemeName;
}

export function conversationRowSource(conv: ConversationSummary): RowSource {
  const names = participantNames(conv.participants);
  return {
    id: conv.id,
    conversationId: conv.id,
    who: names || 'Moi',
    whoList: conv.participants,
    whoPrefix: '',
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
    size: conv.size,
    folder: conv.lastFolder,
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
    whoList: outgoing ? message.to : [message.from],
    whoPrefix: outgoing ? 'À : ' : '',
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
    size: message.size,
    folder: { accountId: message.accountId, role: message.folderRole, name: message.folderName ?? '' },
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
  /** Lignes dessinées, de haut en bas ; l'aperçu n'y est que s'il a quelque chose à montrer. */
  order: RowLine[];
  /** Première des deux lignes de texte (sujet ou interlocuteurs), puis l'autre. */
  primary: string;
  secondary: string;
  /** Interlocuteurs non nommés, quand l'adresse complète du premier est affichée. */
  whoExtra: number;
  preview: string;
  previewLines: 0 | 1 | 2 | 3;
  /** Hauteur réservée même si l'aperçu est plus court. */
  previewFixed: boolean;
  dateText: string;
  dateIso: string;
  datePlace: DisplaySettings['datePlace'];
  unread: boolean;
  unreadCount: number;
  messageCount: number;
  avatar: { initials: string } | null;
  color: string;
  colorTarget: DisplaySettings['colorTarget'];
  /** Couleurs des comptes concernés ; vide si le liseré est masqué. */
  accountColors: string[];
  /** Onglet du compte, au bord supérieur. */
  tab: { text: string; color: string } | null;
  size: { text: string; place: 'tab' | 'column' } | null;
  chips: RowChip[];
  extraChips: number;
  /**
   * Place des pastilles : à côté du sujet (sans aperçu), devant l'aperçu (une ligne),
   * ou sur leur propre ligne (aperçu long ou densité aérée). Null s'il n'y en a pas.
   */
  chipsPlace: 'subject' | 'inline' | 'below' | null;
  heat: { value: number; color: string } | null;
  /** Couleur du triangle dans le coin ; null s'il n'y a rien à signaler. */
  corner: string | null;
  /** Null si la priorité est normale ou si le badge est masqué. */
  priority: { level: Priority; name: string } | null;
  priorityPlace: DisplaySettings['priorityPlace'];
  attachmentPlace: DisplaySettings['attachmentPlace'];
  icons: { attachment: boolean; flagged: boolean; pinned: boolean; muted: boolean; draft: boolean; outgoing: boolean };
  /** Étoile toujours visible, à toucher ; null si elle n'est pas dans la colonne. */
  star: { on: boolean } | null;
  density: DisplaySettings['density'];
  textScale: DisplaySettings['textScale'];
  /** Fond choisi et encres assorties ; null = thème. */
  surface: { background: string; ink: string; ink2: string; ink3: string } | null;
  subjectColor: string | null;
  subjectBold: boolean | null;
  boldWho: boolean;
}

export const MAX_CHIPS = 2;

function chipsPlace(count: number, display: DisplaySettings): RowModel['chipsPlace'] {
  if (count === 0) return null;
  if (display.chipsPlace === 'line') return 'subject';
  if (display.chipsPlace === 'below' || display.density === 'comfortable' || display.previewLines > 1) return 'below';
  return display.previewLines === 0 ? 'subject' : 'inline';
}

/** Interlocuteurs selon le format choisi. Avec l'adresse, la place manque : le premier en entier, les autres comptés. */
function whoText(source: RowSource, format: DisplaySettings['senderFormat']): { text: string; extra: number } {
  const [first, ...rest] = source.whoList;
  if (format === 'name' || !first) return { text: source.who, extra: 0 };
  const text = format === 'address' ? first.address : formatAddress(first);
  return { text: `${source.whoPrefix}${text}`, extra: rest.length };
}

export const FOLDER_ROLE_NAMES: Record<FolderRole, string | null> = {
  inbox: 'Réception',
  sent: 'Envoyés',
  drafts: 'Brouillons',
  trash: 'Corbeille',
  spam: 'Indésirables',
  archive: 'Archives',
  // Seul le vrai nom du dossier renseigne.
  all: null,
  other: null,
};

function accountTab(source: RowSource, mode: DisplaySettings['accountTab'], accounts: Account[]): RowModel['tab'] {
  if (mode === 'none') return null;
  const account = accounts.find((a) => a.id === (source.folder?.accountId ?? source.accountIds[0]));
  if (!account) return null;
  if (mode === 'name') return { text: account.label, color: account.color };
  const folder = mode === 'addressFolder' && source.folder ? (FOLDER_ROLE_NAMES[source.folder.role] ?? source.folder.name) : '';
  return { text: folder ? `${account.email} : ${folder}` : account.email, color: account.color };
}

const PRIORITY_CORNER: Record<Priority, string | null> = { 0: '#64748b', 1: '#94a3b8', 2: null, 3: '#f59e0b', 4: '#dc2626' };
/** Repère « non lu » du coin : l'accent bleu du thème. */
const UNREAD_CORNER: Record<ThemeName, string> = { light: '#2f6fed', dark: '#7eaaff' };

function cornerColor(source: RowSource, marker: DisplaySettings['cornerMarker'], ctx: RowContext): string | null {
  switch (marker) {
    case 'conversation':
      return source.color;
    case 'heat':
      return heatColor(source.heat, ctx.heat);
    case 'priority':
      return PRIORITY_CORNER[source.effectivePriority];
    case 'unread':
      return source.unreadCount > 0 ? UNREAD_CORNER[ctx.theme ?? 'light'] : null;
    default:
      return null;
  }
}

function markColor(source: RowSource, display: DisplaySettings, ctx: RowContext): string {
  if (display.colorSource === 'heat') return heatColor(source.heat, ctx.heat);
  if (display.colorSource === 'account') return ctx.accounts.find((a) => a.id === source.accountIds[0])?.color ?? source.color;
  return source.color;
}

export function buildRowModel(source: RowSource, settings: DisplaySettings, ctx: RowContext): RowModel {
  // Des réglages venus d'une version antérieure peuvent ignorer les champs récents.
  const display: DisplaySettings = { ...DEFAULT_SETTINGS.display, ...settings };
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
  const who = whoText(source, display.senderFormat);
  const order = lineOrderOf(display);
  const whoFirst = order.indexOf('who') < order.indexOf('subject');
  const preview = display.previewLines > 0 ? frenchSpaces(source.snippet) : '';
  const previewFixed = display.previewHeight === 'fixed' && display.previewLines > 0;
  const hasFoot = preview !== '' || previewFixed || place === 'inline' || place === 'below';
  const unread = source.unreadCount > 0;
  const state = display.rowColors[ctx.theme ?? 'light'][unread ? 'unread' : 'read'];
  return {
    id: source.id,
    order: hasFoot ? order : order.filter((l) => l !== 'preview'),
    primary: whoFirst ? who.text : source.title,
    secondary: whoFirst ? source.title : who.text,
    whoExtra: who.extra,
    preview,
    previewLines: display.previewLines,
    previewFixed,
    dateText: formatListDate(source.date, display.dateFormat, ctx.now),
    dateIso: source.date,
    datePlace: display.datePlace,
    unread,
    unreadCount: display.showUnreadCount ? source.unreadCount : 0,
    messageCount: display.showMessageCount ? source.messageCount : 0,
    avatar: display.showAvatars ? { initials: initials(source.whoAddress) } : null,
    color: markColor(source, display, ctx),
    colorTarget: display.colorTarget,
    accountColors,
    tab: accountTab(source, display.accountTab, ctx.accounts),
    size: display.sizePlace !== 'none' && source.size !== undefined ? { text: formatSize(source.size), place: display.sizePlace } : null,
    chips: chipsAll.slice(0, maxChips),
    extraChips: Math.max(0, chipsAll.length - maxChips),
    chipsPlace: place,
    heat: display.showHeatBar ? { value: Math.round(source.heat), color: heatColor(source.heat, ctx.heat) } : null,
    corner: cornerColor(source, display.cornerMarker, ctx),
    priority: showPriority ? { level: source.effectivePriority, name: PRIORITY_NAMES[source.effectivePriority] } : null,
    priorityPlace: display.priorityPlace,
    attachmentPlace: display.attachmentPlace,
    icons: {
      attachment: display.showAttachmentIcon && source.hasAttachments,
      flagged: display.starPlace === 'icons' && source.flagged,
      pinned: source.pinned,
      muted: source.muted,
      draft: source.hasDraft,
      // À plat, « À : … » le dit déjà.
      outgoing: source.outgoing && !source.messageId,
    },
    star: display.starPlace === 'column' ? { on: source.flagged } : null,
    density: display.density,
    textScale: display.textScale,
    surface: state.background ? { background: state.background, ...inksOn(state.background) } : null,
    // En sourdine, la ligne reste estompée quelle que soit la couleur choisie.
    subjectColor: source.muted ? null : state.subject,
    subjectBold: state.bold,
    boldWho: display.boldWho,
  };
}

/** Contraste du sujet sur son fond, avec les couleurs choisies ou, à défaut, celles du thème. */
export function subjectContrast(colors: DisplaySettings['rowColors'], theme: ThemeName, state: RowState): { ratio: number; subject: string; background: string } {
  const chosen = colors[theme][state];
  const background = chosen.background ?? THEME_ROW[theme][state].background;
  // Fond choisi sans couleur de sujet : l'encre s'accorde au fond.
  const auto = chosen.background ? inksOn(chosen.background)[state === 'unread' ? 'ink' : 'ink2'] : THEME_ROW[theme][state].subject;
  const subject = chosen.subject ?? auto;
  return { ratio: contrast(subject, background), subject, background };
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
