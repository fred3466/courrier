/** Lecture de BODYSTRUCTURE, décodage des parties, extraction de texte. Fonctions pures. */
import type { MessageStructureObject } from 'imapflow';
import type { AttachmentMeta } from '@courrier/shared';
import type { BodyPart, BodyParts } from '../db/rows';

export interface ParsedStructure {
  parts: BodyParts;
  attachments: AttachmentMeta[];
  /** Au moins une vraie pièce jointe (les images incluses dans le HTML ne comptent pas). */
  hasAttachments: boolean;
}

const EXTENSIONS: Record<string, string> = {
  'application/pdf': 'pdf',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'text/calendar': 'ics',
  'message/rfc822': 'eml',
  'text/plain': 'txt',
  'text/html': 'html',
  'application/zip': 'zip',
};

function sanitizeFilename(name: string): string {
  // eslint-disable-next-line no-control-regex
  return name.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/[\\/]+/g, '_').trim().slice(0, 200);
}

/** Taille réelle approchée d'une partie, à partir de sa taille encodée. */
function decodedSize(size: number | undefined, encoding: string | undefined): number {
  const n = size ?? 0;
  return (encoding ?? '').toLowerCase() === 'base64' ? Math.floor((n * 3) / 4.1) : n;
}

/** Sépare le corps (texte, HTML) des pièces jointes. L'identifiant d'une pièce jointe est son numéro de partie MIME. */
export function parseStructure(root: MessageStructureObject | undefined): ParsedStructure {
  const parts: BodyParts = { text: [], html: [] };
  const attachments: AttachmentMeta[] = [];
  let hasAttachments = false;

  const walk = (node: MessageStructureObject, parentType: string): void => {
    const type = (node.type ?? 'text/plain').toLowerCase();
    if (node.childNodes?.length && !type.startsWith('message/')) {
      for (const child of node.childNodes) walk(child, type);
      return;
    }
    if (type.startsWith('multipart/')) return;
    const part = node.part ?? '1';
    const disposition = (node.disposition ?? '').toLowerCase();
    const filename = node.dispositionParameters?.filename ?? node.parameters?.name ?? '';
    const isBody = (type === 'text/plain' || type === 'text/html') && disposition !== 'attachment' && !filename;
    if (isBody) {
      const body: BodyPart = {
        part,
        encoding: (node.encoding ?? '7bit').toLowerCase(),
        charset: (node.parameters?.charset ?? 'utf-8').toLowerCase(),
        size: node.size ?? 0,
      };
      // Dans un multipart/alternative, chaque forme est une version du même contenu ; ailleurs elles se suivent.
      (type === 'text/html' ? parts.html : parts.text).push(body);
      return;
    }
    const contentId = (node.id ?? '').replace(/^<|>$/g, '').trim();
    const inline = type.startsWith('image/') && !!contentId && (disposition === 'inline' || (disposition !== 'attachment' && parentType === 'multipart/related'));
    // Signature S/MIME ou PGP détachée : sans intérêt comme pièce jointe visible.
    const isSignature = type === 'application/pgp-signature' || type === 'application/pkcs7-signature' || type === 'application/x-pkcs7-signature';
    attachments.push({
      id: part,
      filename: sanitizeFilename(filename) || `${inline ? 'image' : type === 'message/rfc822' ? 'message' : 'piece-jointe'}-${part.replace(/\./g, '-')}${EXTENSIONS[type] ? `.${EXTENSIONS[type]}` : ''}`,
      contentType: type,
      size: decodedSize(node.size, node.encoding),
      inline,
      ...(contentId ? { contentId } : {}),
    });
    if (!inline && !isSignature) hasAttachments = true;
  };
  if (root) walk(root, '');
  return { parts, attachments, hasAttachments };
}

function decodeQuotedPrintable(input: Buffer): Buffer {
  const text = input.toString('latin1').replace(/[ \t]+(\r?\n|$)?/g, (all, end?: string) => end ?? all).replace(/=\r?\n/g, '');
  const out = Buffer.allocUnsafe(text.length);
  let n = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 61 /* = */) {
      const hex = text.slice(i + 1, i + 3);
      if (/^[0-9a-f]{2}$/i.test(hex)) {
        out[n++] = parseInt(hex, 16);
        i += 2;
        continue;
      }
      // Séquence coupée en fin d'extrait : on l'ignore.
      if (i + 3 > text.length) break;
    }
    out[n++] = c & 255;
  }
  return out.subarray(0, n);
}

/** Annule l'encodage de transfert (tolère un contenu tronqué). */
export function decodeTransfer(data: Buffer, encoding: string): Buffer {
  switch (encoding.toLowerCase()) {
    case 'base64': {
      const clean = data.toString('latin1').replace(/[^A-Za-z0-9+/=]/g, '');
      return Buffer.from(clean.slice(0, clean.length - (clean.length % 4)), 'base64');
    }
    case 'quoted-printable':
      return decodeQuotedPrintable(data);
    default:
      return data;
  }
}

export function decodeCharset(data: Buffer, charset: string): string {
  let label = (charset || 'utf-8').trim().toLowerCase().replace(/^["']|["']$/g, '');
  if (label === 'us-ascii' || label === 'ascii' || label === 'utf8') label = 'utf-8';
  if (label === 'utf-8') {
    // Beaucoup de courriers annoncent UTF-8 ou ASCII à tort : repli sur windows-1252.
    const text = new TextDecoder('utf-8').decode(data);
    const bad = (text.match(/\ufffd/g) ?? []).length;
    return bad > 2 && bad > data.length / 200 ? new TextDecoder('windows-1252').decode(data) : text;
  }
  try {
    return new TextDecoder(label).decode(data);
  } catch {
    return new TextDecoder('windows-1252').decode(data);
  }
}

export function decodePart(data: Buffer, part: Pick<BodyPart, 'encoding' | 'charset'>): string {
  return decodeCharset(decodeTransfer(data, part.encoding), part.charset).replace(/\r\n?/g, '\n').replace(/\u0000/g, '');
}

const ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', eacute: 'é', egrave: 'è', ecirc: 'ê', euml: 'ë', agrave: 'à', acirc: 'â',
  ccedil: 'ç', ugrave: 'ù', ucirc: 'û', uuml: 'ü', icirc: 'î', iuml: 'ï', ocirc: 'ô', ouml: 'ö', oelig: 'œ', Eacute: 'É', Egrave: 'È',
  Agrave: 'À', Ccedil: 'Ç', euro: '€', laquo: '«', raquo: '»', hellip: '…', ndash: '–', mdash: '—', rsquo: '’', lsquo: '‘', ldquo: '“',
  rdquo: '”', deg: '°', copy: '©', reg: '®', trade: '™', middot: '·', bull: '•', zwnj: '', zwj: '', shy: '',
};

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (all, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : '';
    }
    return ENTITIES[e] ?? ENTITIES[e.toLowerCase()] ?? all;
  });
}

/** Éléments dont le contenu ne se lit pas. */
const SILENT = new Set(['style', 'script', 'head', 'title', 'template']);
const LINE_AFTER = new Set(['p', 'div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'tr', 'table', 'ul', 'ol', 'blockquote', 'section', 'article', 'header', 'footer']);

/** Texte entre les balises, lu en un seul passage : un courrier hostile ne doit pas pouvoir occuper le serveur. */
function readHtml(html: string): string {
  const out: string[] = [];
  const unclosed = new Set<string>();
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt < 0) {
      out.push(html.slice(i).replace(/[ \t\r\n]+/g, ' '));
      break;
    }
    if (lt > i) out.push(html.slice(i, lt).replace(/[ \t\r\n]+/g, ' '));
    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4);
      if (end < 0) break;
      out.push(' ');
      i = end + 3;
      continue;
    }
    if (!/[a-z/!?]/i.test(html[lt + 1] ?? '')) {
      out.push('<');
      i = lt + 1;
      continue;
    }
    const gt = html.indexOf('>', lt);
    if (gt < 0) break;
    i = gt + 1;
    const [, slash = '', raw = ''] = /^<(\/?)([a-z][a-z0-9]*)/i.exec(html.slice(lt, Math.min(gt, lt + 20))) ?? [];
    const name = raw.toLowerCase();
    if (slash) {
      if (LINE_AFTER.has(name)) out.push('\n');
      else if (name === 'td' || name === 'th') out.push(' ');
    } else if (name === 'br') out.push('\n');
    else if (name === 'li') out.push('\n• ');
    else if (SILENT.has(name) && !unclosed.has(name)) {
      const close = new RegExp(`</${name}\\s*>`, 'gi');
      close.lastIndex = i;
      if (close.exec(html)) {
        out.push(' ');
        i = close.lastIndex;
      } else if (name === 'style' || name === 'script') break;
      else unclosed.add(name);
    }
  }
  return out.join('');
}

/** Version texte d'un HTML : lisible, sans balises, avec les sauts de ligne principaux. */
export function htmlToText(html: string): string {
  const text = readHtml(html);
  return decodeEntities(text)
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Extrait d'une ligne pour les listes : sans citations ni caractères invisibles. */
export function makeSnippet(text: string, max = 220): string {
  const lines = text.split('\n');
  const kept: string[] = [];
  for (const line of lines) {
    const t = line.trim();
    if (t.startsWith('>')) continue;
    // Début d'une citation : on s'arrête s'il y a déjà du contenu.
    if (kept.length > 0 && (/^(le|on) .{5,120}(a écrit|wrote)\s*:?$/i.test(t) || /^-{3,}\s*(message|original|forwarded)/i.test(t))) break;
    if (t === '--') break;
    if (t) kept.push(t);
    if (kept.join(' ').length > max * 2) break;
  }
  const flat = (kept.length ? kept.join(' ') : text)
    .replace(/[\u200b-\u200f\u034f\u00ad\ufeff\u2060-\u2064]/g, '')
    .replace(/https?:\/\/\S{60,}/g, '…')
    .replace(/\s+/g, ' ')
    .trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
}
