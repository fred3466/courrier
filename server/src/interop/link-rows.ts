/** Liens externes tels que lus en base. */
import type { ExternalLink, Id } from '@courrier/shared';
import { prep, type Db } from '../db/index';

export interface LinkRow {
  id: Id;
  conversation_id: Id;
  app: string;
  kind: string;
  external_id: string;
  title: string | null;
  url: string | null;
  created_at: string;
}

export function toLink(l: LinkRow): ExternalLink {
  return {
    id: l.id,
    conversationId: l.conversation_id,
    app: l.app,
    kind: l.kind,
    externalId: l.external_id,
    ...(l.title ? { title: l.title } : {}),
    ...(l.url ? { url: l.url } : {}),
    createdAt: l.created_at,
  };
}

export function loadLinks(db: Db, conversationId: Id): ExternalLink[] {
  return (prep(db, 'SELECT * FROM external_links WHERE conversation_id = ? ORDER BY created_at, id').all(conversationId) as LinkRow[]).map(toLink);
}
