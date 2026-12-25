/** Mise en forme des dates, des noms et des tailles (tout en français). */
import type { Address } from '@courrier/shared';

const DAY = 86_400_000;

export function startOfDay(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function two(n: number): string {
  return String(n).padStart(2, '0');
}

export function formatTime(ms: number): string {
  const d = new Date(ms);
  return `${two(d.getHours())}:${two(d.getMinutes())}`;
}

const MONTHS_SHORT = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];
const MONTHS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
const WEEKDAYS_SHORT = ['dim.', 'lun.', 'mar.', 'mer.', 'jeu.', 'ven.', 'sam.'];
const WEEKDAYS = ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'];

/** Date courte pour les listes : relative (« 12 min », « hier »), absolue (« 24 déc. », l'heure aujourd'hui) ou absolue avec heure (« 24 déc. 16:03 »). */
export function formatListDate(isoDate: string, mode: 'relative' | 'absolute' | 'absoluteTime', now: number): string {
  const t = Date.parse(isoDate);
  if (Number.isNaN(t)) return '';
  const d = new Date(t);
  const today = startOfDay(now);
  const sameYear = d.getFullYear() === new Date(now).getFullYear();
  if (mode !== 'relative') {
    if (mode === 'absolute' && t >= today) return formatTime(t);
    const day = sameYear ? `${d.getDate()} ${MONTHS_SHORT[d.getMonth()] ?? ''}` : `${two(d.getDate())}/${two(d.getMonth() + 1)}/${two(d.getFullYear() % 100)}`;
    return mode === 'absoluteTime' ? `${day} ${formatTime(t)}` : day;
  }
  const diff = now - t;
  if (diff < 60_000) return "à l'instant";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} min`;
  if (t >= today) return formatTime(t);
  if (t >= today - DAY) return 'hier';
  if (t >= today - 6 * DAY) return WEEKDAYS_SHORT[d.getDay()] ?? '';
  if (sameYear) return `${d.getDate()} ${MONTHS_SHORT[d.getMonth()] ?? ''}`;
  return `${two(d.getDate())}/${two(d.getMonth() + 1)}/${two(d.getFullYear() % 100)}`;
}

/** Date complète pour la lecture : « jeudi 24 décembre à 14:32 ». */
export function formatFullDate(isoDate: string, now: number): string {
  const t = Date.parse(isoDate);
  if (Number.isNaN(t)) return '';
  const d = new Date(t);
  const today = startOfDay(now);
  if (t >= today) return formatTime(t);
  if (t >= today - DAY) return `hier à ${formatTime(t)}`;
  const year = d.getFullYear() === new Date(now).getFullYear() ? '' : ` ${d.getFullYear()}`;
  return `${WEEKDAYS[d.getDay()] ?? ''} ${d.getDate() === 1 ? '1er' : d.getDate()} ${MONTHS[d.getMonth()] ?? ''}${year} à ${formatTime(t)}`;
}

/** Durée écoulée en clair : « il y a 3 h », « il y a 2 jours ». */
export function formatAgo(isoDate: string | undefined, now: number): string {
  if (!isoDate) return 'jamais';
  const diff = Math.max(0, now - Date.parse(isoDate));
  if (diff < 60_000) return "à l'instant";
  if (diff < 3_600_000) return `il y a ${Math.floor(diff / 60_000)} min`;
  if (diff < DAY) return `il y a ${Math.floor(diff / 3_600_000)} h`;
  const days = Math.floor(diff / DAY);
  return days === 1 ? 'il y a 1 jour' : `il y a ${days} jours`;
}

export type DateGroup = 'today' | 'yesterday' | 'week' | 'month' | 'older';

export const DATE_GROUP_NAMES: Record<DateGroup, string> = {
  today: "Aujourd'hui",
  yesterday: 'Hier',
  week: 'Cette semaine',
  month: 'Ce mois-ci',
  older: 'Plus ancien',
};

export function dateGroupOf(isoDate: string, now: number): DateGroup {
  const t = Date.parse(isoDate);
  const today = startOfDay(now);
  if (t >= today) return 'today';
  if (t >= today - DAY) return 'yesterday';
  if (t >= today - 6 * DAY) return 'week';
  if (t >= today - 30 * DAY) return 'month';
  return 'older';
}

/** Nom à afficher pour une adresse : le nom, sinon la partie locale. */
export function displayName(a: Address | undefined | null): string {
  if (!a) return '';
  if (a.name && a.name.trim()) return a.name.trim();
  return a.address.split('@')[0] ?? a.address;
}

function firstToken(name: string): string {
  return name.split(/\s+/)[0] ?? name;
}

/** Liste compacte d'interlocuteurs : noms complets jusqu'à deux, prénoms au-delà. */
export function participantNames(list: Address[], max = 4): string {
  if (list.length === 0) return '';
  if (list.length <= 2) return list.map(displayName).join(', ');
  const shown = list.slice(0, max).map((a) => firstToken(displayName(a)));
  const rest = list.length - shown.length;
  return rest > 0 ? `${shown.join(', ')} +${rest}` : shown.join(', ');
}

export function initials(a: Address | undefined | null): string {
  const name = displayName(a);
  const words = name.split(/[\s\-–.]+/).filter((w) => /[\p{L}\p{N}]/u.test(w));
  const first = words[0]?.[0] ?? '?';
  const second = words.length > 1 ? (words[words.length - 1]?.[0] ?? '') : '';
  return (first + second).toUpperCase();
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} o`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} Ko`;
  return `${(bytes / (1024 * 1024)).toFixed(1).replace('.', ',')} Mo`;
}

/** Espaces insécables autour de la ponctuation double : elle ne commence ni ne finit jamais seule une ligne. */
export function frenchSpaces(text: string): string {
  return text.replace(/« /g, '«\u00a0').replace(/ ([:;?!»])/g, '\u00a0$1');
}

export function plural(n: number, one: string, many: string): string {
  return `${n} ${n > 1 ? many : one}`;
}

export function formatAddress(a: Address): string {
  return a.name ? `${a.name} <${a.address}>` : a.address;
}

/** Analyse une saisie « Nom <adresse> » ou « adresse ». */
export function parseAddress(input: string): Address | null {
  const text = input.trim().replace(/[;,]+$/, '').trim();
  if (!text) return null;
  const angle = /^(.*)<([^<>\s]+@[^<>\s]+)>$/.exec(text);
  if (angle) {
    const name = (angle[1] ?? '').trim().replace(/^"|"$/g, '');
    return name ? { name, address: angle[2] ?? '' } : { address: angle[2] ?? '' };
  }
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) return { address: text };
  return null;
}
