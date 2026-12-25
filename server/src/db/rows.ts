/** Lignes SQLite telles que lues, et leur traduction vers les types du contrat. */
import type {
  Address,
  AttachmentMeta,
  FolderRole,
  Id,
  MessageSummary,
  Priority,
  Security,
  AuthKind,
  AccountState,
  ColorMode,
  ConversationIdentity,
} from '@courrier/shared';
import { parseJson } from '../util';

export interface AccountRow {
  id: Id;
  email: string;
  display_name: string;
  label: string;
  color: string;
  provider_id: string | null;
  imap_host: string;
  imap_port: number;
  imap_security: Security;
  smtp_host: string;
  smtp_port: number;
  smtp_security: Security;
  imap_allow_invalid_cert: number;
  smtp_allow_invalid_cert: number;
  username: string;
  auth_kind: AuthKind;
  secret_enc: string;
  enabled: number;
  signature: string | null;
  sync_days: number;
  state: AccountState;
  last_sync_at: string | null;
  last_error: string | null;
  initial_sync_done: number;
  position: number;
  created_at: string;
}

export interface FolderRow {
  id: Id;
  account_id: Id;
  path: string;
  name: string;
  role: FolderRole;
  role_locked: number;
  sync_enabled: number;
  uid_validity: string | null;
  uid_next: number | null;
  highest_modseq: string | null;
  total: number;
  last_sync_at: string | null;
}

/** Partie MIME du corps, telle que décrite par BODYSTRUCTURE. */
export interface BodyPart {
  part: string;
  encoding: string;
  charset: string;
  size: number;
}

export interface BodyParts {
  text: BodyPart[];
  html: BodyPart[];
}

export interface MessageRow {
  id: Id;
  account_id: Id;
  folder_id: Id;
  uid: number;
  conversation_id: Id | null;
  conversation_locked: number;
  message_id: string | null;
  in_reply_to: string | null;
  refs_json: string;
  subject: string;
  norm_subject: string;
  from_name: string | null;
  from_addr: string;
  to_json: string;
  cc_json: string;
  bcc_json: string;
  reply_to_json: string;
  date: string;
  size: number;
  seen: number;
  flagged: number;
  answered: number;
  draft: number;
  direction: 'in' | 'out';
  snippet: string;
  has_attachments: number;
  attachments_json: string;
  body_text: string | null;
  body_html: string | null;
  body_fetched: number;
  parts_json: string;
  preview_done: number;
  gm_msgid: string | null;
  gm_thrid: string | null;
  created_at: string;
}

/** Message accompagné du rôle de son dossier (jointure usuelle). */
export type MessageWithRole = MessageRow & { folder_role: FolderRole };

export interface ConversationRow {
  id: Id;
  title: string;
  custom_title: string | null;
  norm_subject: string;
  identity: ConversationIdentity;
  priority: Priority | null;
  color_mode: ColorMode;
  color: string | null;
  pinned: number;
  muted: number;
  view_score: number;
  view_score_at: string | null;
  view_count: number;
  last_viewed_at: string | null;
  message_count: number;
  unread_count: number;
  last_message_at: string | null;
  last_incoming_at: string | null;
  in_inbox: number;
  in_archive: number;
  in_trash: number;
  in_spam: number;
  live: number;
  has_sent: number;
  has_attachments: number;
  flagged: number;
  snippet: string;
  last_from_json: string | null;
  last_direction: 'in' | 'out' | null;
  participants_json: string;
  account_ids_json: string;
  created_at: string;
}

export interface DraftRow {
  id: Id;
  account_id: Id;
  to_json: string;
  cc_json: string;
  bcc_json: string;
  subject: string;
  body_text: string;
  body_html: string | null;
  reply_mode: string | null;
  related_message_id: Id | null;
  conversation_id: Id | null;
  status: 'draft' | 'sending' | 'error';
  error: string | null;
  origin: 'local' | 'remote';
  remote_message_id: Id | null;
  in_reply_to: string | null;
  refs_json: string;
  remote_dirty: number;
  body_loaded: number;
  updated_at: string;
  created_at: string;
}

export interface DraftAttachmentRow {
  id: Id;
  draft_id: Id;
  filename: string;
  content_type: string;
  size: number;
  path: string;
}

/** Colonnes d'un message utiles aux listes (sans les corps, volumineux). */
export const MESSAGE_LIST_COLUMNS = `m.id, m.account_id, m.folder_id, m.uid, m.conversation_id, m.conversation_locked, m.message_id,
  m.in_reply_to, m.refs_json, m.subject, m.norm_subject, m.from_name, m.from_addr, m.to_json, m.cc_json, m.bcc_json, m.reply_to_json,
  m.date, m.size, m.seen, m.flagged, m.answered, m.draft, m.direction, m.snippet, m.has_attachments, m.attachments_json,
  m.body_fetched, m.parts_json, m.preview_done, m.gm_msgid, m.gm_thrid, m.created_at, f.role AS folder_role, f.name AS folder_name`;

export type MessageListRow = Omit<MessageWithRole, 'body_text' | 'body_html'> & { folder_name: string };

export function fromOf(row: Pick<MessageRow, 'from_name' | 'from_addr'>): Address {
  return row.from_name ? { name: row.from_name, address: row.from_addr } : { address: row.from_addr };
}

export function toMessageSummary(row: MessageListRow, labelIds: Id[] = []): MessageSummary {
  return {
    id: row.id,
    accountId: row.account_id,
    folderId: row.folder_id,
    folderRole: row.folder_role,
    conversationId: row.conversation_id ?? '',
    subject: row.subject,
    from: fromOf(row),
    to: parseJson<Address[]>(row.to_json, []),
    cc: parseJson<Address[]>(row.cc_json, []),
    date: row.date,
    snippet: row.snippet,
    flags: { seen: !!row.seen, flagged: !!row.flagged, answered: !!row.answered, draft: !!row.draft },
    hasAttachments: !!row.has_attachments,
    direction: row.direction,
    labelIds,
    ...(row.size > 0 ? { size: row.size } : {}),
    folderName: row.folder_name,
  };
}

export function attachmentsOf(row: Pick<MessageRow, 'attachments_json'>): AttachmentMeta[] {
  return parseJson<AttachmentMeta[]>(row.attachments_json, []);
}

export function bodyPartsOf(row: Pick<MessageRow, 'parts_json'>): BodyParts {
  const p = parseJson<Partial<BodyParts>>(row.parts_json, {});
  return { text: p.text ?? [], html: p.html ?? [] };
}
