/** Lecture IMAP : enveloppes, extraits de texte. Aucune écriture en base ici. */
import type { FetchMessageObject, FetchQueryObject, ImapFlow } from 'imapflow';
import type { Id } from '@courrier/shared';
import { bodyPartsOf, type BodyPart, type BodyParts } from '../../db/rows';
import { cleanAddress, cleanAddresses, compactUids, parseMessageIds, stripAngles, toIso } from '../../util';
import { decodeCharset, decodePart, decodeTransfer, htmlToText, makeSnippet, parseStructure } from '../mime';
import type { NewMessage } from '../pipeline';

/** Octets encodés lus par message pour l'extrait : assez pour les règles et la recherche, sans télécharger les pavés. */
const TEXT_EXCERPT_BYTES = 32 * 1024;
const HTML_EXCERPT_BYTES = 96 * 1024;
const DAY_MS = 86_400_000;

function headerValue(headers: string, name: string): string {
  const m = new RegExp(`^${name}:[ \\t]*((?:.*)(?:\\r?\\n[ \\t]+.*)*)`, 'im').exec(headers);
  return (m?.[1] ?? '').replace(/\r?\n[ \t]+/g, ' ').trim();
}

/** Date affichée : celle de l'en-tête, sauf si elle manque ou part dans le futur. */
function pickDate(envelopeDate: Date | undefined, internalDate: Date | string | undefined): string {
  const internal = internalDate ? new Date(internalDate).getTime() : NaN;
  const envelope = envelopeDate ? new Date(envelopeDate).getTime() : NaN;
  const reference = Number.isFinite(internal) ? internal : Date.now();
  if (!Number.isFinite(envelope) || envelope <= 0 || envelope > reference + DAY_MS) return toIso(reference);
  return toIso(envelope);
}

export function toNewMessage(m: FetchMessageObject): NewMessage {
  const env = m.envelope ?? {};
  const headers = m.headers ? m.headers.toString('utf8') : '';
  const structure = parseStructure(m.bodyStructure);
  const inReplyTo = parseMessageIds(env.inReplyTo ?? headerValue(headers, 'In-Reply-To'))[0] ?? null;
  const flags = m.flags ?? new Set<string>();
  return {
    uid: m.uid,
    messageId: stripAngles(env.messageId),
    inReplyTo,
    refs: parseMessageIds(headerValue(headers, 'References')),
    subject: (env.subject ?? '').replace(/[\r\n\t]+/g, ' ').trim(),
    from: cleanAddress(env.from?.[0]) ?? cleanAddress(env.sender?.[0]),
    to: cleanAddresses(env.to),
    cc: cleanAddresses(env.cc),
    bcc: cleanAddresses(env.bcc),
    replyTo: cleanAddresses(env.replyTo),
    date: pickDate(env.date, m.internalDate),
    size: m.size ?? 0,
    seen: flags.has('\\Seen'),
    flagged: flags.has('\\Flagged'),
    answered: flags.has('\\Answered'),
    draft: flags.has('\\Draft'),
    parts: structure.parts,
    attachments: structure.attachments,
    hasAttachments: structure.hasAttachments,
    gmMsgid: m.emailId ?? null,
    gmThrid: m.threadId ?? null,
    courrierDraftId: headerValue(headers, 'X-Courrier-Draft') || null,
  };
}

const ENVELOPE_QUERY: FetchQueryObject = {
  uid: true,
  flags: true,
  envelope: true,
  bodyStructure: true,
  internalDate: true,
  size: true,
  threadId: true,
  headers: ['references', 'in-reply-to', 'x-courrier-draft'],
};

/** Peut renvoyer moins de messages que demandé : ceux que le serveur ou la bibliothèque ne sait pas décrire (voir `fetchPlainly`). */
export async function fetchEnvelopes(client: ImapFlow, uids: number[]): Promise<NewMessage[]> {
  if (uids.length === 0) return [];
  const wanted = new Set(uids);
  const out: NewMessage[] = [];
  for await (const m of client.fetch(compactUids(uids), ENVELOPE_QUERY, { uid: true })) {
    if (!m.uid || !wanted.delete(m.uid)) continue;
    try {
      out.push(toNewMessage(m));
    } catch {
      // Enveloppe illisible : l'appelant relira ce message autrement.
    }
  }
  return out;
}

function decodeWords(value: string): string {
  return value
    .replace(/(\?=)\s+(?==\?)/g, '$1')
    .replace(/=\?([^?\s]+)\?([bq])\?([^?]*)\?=/gi, (_all, charset: string, kind: string, data: string) =>
      decodeCharset(decodeTransfer(Buffer.from(kind.toLowerCase() === 'q' ? data.replace(/_/g, ' ') : data, 'latin1'), kind.toLowerCase() === 'q' ? 'quoted-printable' : 'base64'), charset.split('*')[0] ?? 'utf-8'),
    );
}

/** Secours pour un courrier mal formé : en-têtes bruts, et corps d'un seul tenant. Null s'il n'est plus sur le serveur. */
export async function fetchPlainly(client: ImapFlow, uid: number): Promise<NewMessage | null> {
  const m = await client.fetchOne(
    String(uid),
    { uid: true, flags: true, internalDate: true, size: true, headers: ['from', 'to', 'subject', 'date', 'message-id', 'references', 'in-reply-to', 'content-type', 'content-transfer-encoding'] },
    { uid: true },
  );
  if (!m) return null;
  const headers = m.headers ? m.headers.toString('latin1') : '';
  const mailbox = (value: string): { name?: string; address: string } | undefined => {
    const address = /[^\s<>",;]+@[^\s<>",;]+/.exec(value)?.[0];
    const name = decodeWords(value.replace(/<[^>]*>.*$/, '')).replace(/^["'\s]+|["'\s]+$/g, '');
    return address ? { address, ...(name && name !== address ? { name } : {}) } : undefined;
  };
  const type = headerValue(headers, 'Content-Type');
  const from = mailbox(headerValue(headers, 'From'));
  const to = mailbox(headerValue(headers, 'To'));
  const date = new Date(headerValue(headers, 'Date'));
  const plain = toNewMessage({
    ...m,
    envelope: {
      messageId: headerValue(headers, 'Message-ID'),
      subject: decodeWords(headerValue(headers, 'Subject')),
      ...(from ? { from: [from] } : {}),
      ...(to ? { to: [to] } : {}),
      ...(Number.isFinite(date.getTime()) ? { date } : {}),
    },
    bodyStructure: undefined,
  } as FetchMessageObject);
  const part: BodyPart = {
    part: 'TEXT',
    encoding: (headerValue(headers, 'Content-Transfer-Encoding') || '7bit').toLowerCase(),
    charset: /charset="?([\w.:-]+)/i.exec(type)?.[1]?.toLowerCase() ?? 'utf-8',
    size: m.size ?? 0,
  };
  return { ...plain, parts: /text\/html/i.test(type) ? { text: [], html: [part] } : { text: [part], html: [] } };
}

export interface TextTarget {
  key: string;
  uid: number;
  parts: BodyParts;
}

export interface TextResult {
  text: string;
  snippet: string;
}

/** Première partie utile à l'extrait : le texte brut, sinon le HTML. */
function excerptPart(parts: BodyParts): { part: BodyPart; html: boolean } | null {
  const text = parts.text.find((p) => p.size > 0) ?? parts.text[0];
  if (text && (text.size > 3 || parts.html.length === 0)) return { part: text, html: false };
  const html = parts.html[0];
  return html ? { part: html, html: true } : null;
}

/** Octets que coûtera au plus l'extrait d'un message. */
export function excerptBytes(target: TextTarget): number {
  const found = excerptPart(target.parts);
  return found ? Math.min(found.part.size || HTML_EXCERPT_BYTES, found.html ? HTML_EXCERPT_BYTES : TEXT_EXCERPT_BYTES) : 0;
}

/** Extraits de texte d'un lot de messages du dossier ouvert ; regroupe les demandes identiques. */
export async function fetchExcerpts(client: ImapFlow, targets: TextTarget[]): Promise<Map<string, TextResult>> {
  const results = new Map<string, TextResult>();
  const groups = new Map<string, { html: boolean; items: Array<{ target: TextTarget; part: BodyPart }> }>();
  for (const target of targets) {
    const found = excerptPart(target.parts);
    if (!found) {
      results.set(target.key, { text: '', snippet: '' });
      continue;
    }
    const groupKey = `${found.html ? 'h' : 't'}:${found.part.part}`;
    const group = groups.get(groupKey) ?? { html: found.html, items: [] };
    group.items.push({ target, part: found.part });
    groups.set(groupKey, group);
  }
  for (const [groupKey, group] of groups) {
    const partId = groupKey.slice(2);
    const byUid = new Map(group.items.map((i) => [i.target.uid, i]));
    const query: FetchQueryObject = {
      uid: true,
      bodyParts: [{ key: partId, start: 0, maxLength: group.html ? HTML_EXCERPT_BYTES : TEXT_EXCERPT_BYTES }],
    };
    for await (const m of client.fetch(compactUids([...byUid.keys()]), query, { uid: true })) {
      const item = byUid.get(m.uid);
      const data = m.bodyParts?.get(partId.toLowerCase()) ?? (m.bodyParts?.size === 1 ? [...m.bodyParts.values()][0] : undefined);
      if (!item || !data) continue;
      const raw = decodePart(data, item.part);
      const text = group.html ? htmlToText(raw) : /<html|<body|<div/i.test(raw.slice(0, 500)) ? htmlToText(raw) : raw.trim();
      results.set(item.target.key, { text, snippet: makeSnippet(text) });
    }
  }
  return results;
}

/** Complète des messages neufs avec leur extrait, avant ingestion (règles et notifications en ont besoin). */
export async function withExcerpts(client: ImapFlow, messages: NewMessage[]): Promise<NewMessage[]> {
  const excerpts = await fetchExcerpts(client, messages.map((m) => ({ key: String(m.uid), uid: m.uid, parts: m.parts })));
  return messages.map((m) => {
    const e = excerpts.get(String(m.uid));
    return e ? { ...m, text: e.text, snippet: e.snippet } : m;
  });
}

export function textTargetOf(row: { id: Id; uid: number; parts_json: string }): TextTarget {
  return { key: row.id, uid: row.uid, parts: bodyPartsOf(row) };
}

/** UID présents sur le serveur ; lève une erreur si la recherche échoue (ne jamais confondre avec « aucun message »). */
export async function searchUids(client: ImapFlow, query: Parameters<ImapFlow['search']>[0]): Promise<number[]> {
  const found = await client.search(query, { uid: true });
  if (!Array.isArray(found)) throw new Error('Recherche IMAP refusée par le serveur.');
  return found;
}
