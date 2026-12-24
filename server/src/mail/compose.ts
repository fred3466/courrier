/** Fabrication des messages sortants (MIME) et préparation des réponses. */
import fs from 'node:fs';
import MailComposer from 'nodemailer/lib/mail-composer/index.js';
import { stripSubjectPrefixes, type Address, type ReplyMode } from '@courrier/shared';
import { newId } from '../util';

export interface OutgoingAttachment {
  filename: string;
  contentType: string;
  path: string;
}

export interface Outgoing {
  from: Address;
  to: Address[];
  cc: Address[];
  bcc: Address[];
  subject: string;
  text: string;
  html: string | null;
  /** Sans chevrons. */
  messageId: string;
  inReplyTo: string | null;
  references: string[];
  date: Date;
  attachments: OutgoingAttachment[];
  headers?: Record<string, string>;
}

const toMailbox = (a: Address): { name: string; address: string } => ({ name: a.name ?? '', address: a.address });

export function newMessageId(email: string): string {
  const domain = email.slice(email.lastIndexOf('@') + 1).toLowerCase().replace(/[^a-z0-9.-]/g, '') || 'courrier.local';
  return `${newId()}.${Date.now().toString(36)}@${domain}`;
}

/** Message MIME complet. `keepBcc` : pour nos copies (Envoyés, Brouillons), jamais pour l'envoi. */
export function buildMime(m: Outgoing, options: { keepBcc: boolean }): Promise<Buffer> {
  const mail = new MailComposer({
    from: toMailbox(m.from),
    to: m.to.map(toMailbox),
    cc: m.cc.map(toMailbox),
    bcc: m.bcc.map(toMailbox),
    subject: m.subject,
    text: m.text,
    ...(m.html ? { html: m.html } : {}),
    messageId: `<${m.messageId}>`,
    ...(m.inReplyTo ? { inReplyTo: `<${m.inReplyTo}>` } : {}),
    ...(m.references.length ? { references: m.references.map((r) => `<${r}>`).join(' ') } : {}),
    date: m.date,
    ...(m.headers ? { headers: m.headers } : {}),
    // Flux ouverts par nous : Nodemailer n'a le droit de lire ni fichier ni URL de lui-même.
    attachments: m.attachments.map((a) => ({ filename: a.filename, contentType: a.contentType, content: fs.createReadStream(a.path) })),
    disableFileAccess: true,
    disableUrlAccess: true,
  }).compile();
  (mail as unknown as { keepBcc: boolean }).keepBcc = options.keepBcc;
  return new Promise((resolve, reject) => {
    mail.build((err, message) => (err ? reject(err) : resolve(message)));
  });
}

/** Chaîne References d'une réponse : celle du message d'origine, puis son propre identifiant (20 au plus). */
export function replyReferences(original: { message_id: string | null; refs: string[]; in_reply_to: string | null }): string[] {
  const chain = original.refs.length ? [...original.refs] : original.in_reply_to ? [original.in_reply_to] : [];
  if (original.message_id) chain.push(original.message_id);
  const unique = chain.filter((r, i) => chain.lastIndexOf(r) === i);
  // On garde toujours la racine du fil et les plus récents.
  return unique.length > 20 ? [unique[0] ?? '', ...unique.slice(-19)] : unique;
}

export function replySubject(mode: ReplyMode, subject: string): string {
  const bare = stripSubjectPrefixes(subject);
  return mode === 'forward' ? `TR: ${bare}` : `Re: ${bare}`;
}

export function signatureBlock(signature: string | null | undefined): string {
  return signature?.trim() ? `\n\n-- \n${signature.trim()}` : '';
}

export function uniqueAddresses(list: Address[]): Address[] {
  const seen = new Set<string>();
  return list.filter((a) => {
    const key = a.address.toLowerCase();
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export interface QuotedMessage {
  from: Address;
  to: Address[];
  cc: Address[];
  subject: string;
  date: string;
  text: string;
}

const formatAddress = (a: Address): string => (a.name ? `${a.name} <${a.address}>` : a.address);

export function quote(mode: ReplyMode, m: QuotedMessage): string {
  const when = new Date(m.date).toLocaleString('fr-FR', { dateStyle: 'long', timeStyle: 'short' });
  if (mode === 'forward') {
    return [
      '---------- Message transféré ----------',
      `De : ${formatAddress(m.from)}`,
      `Date : ${when}`,
      `Objet : ${m.subject}`,
      `À : ${m.to.map(formatAddress).join(', ')}`,
      ...(m.cc.length ? [`Cc : ${m.cc.map(formatAddress).join(', ')}`] : []),
      '',
      m.text,
    ].join('\n');
  }
  const quoted = m.text
    .trimEnd()
    .split('\n')
    .map((line) => (line.startsWith('>') ? `>${line}` : `> ${line}`))
    .join('\n');
  return `Le ${when}, ${m.from.name ?? m.from.address} a écrit :\n${quoted}`;
}
