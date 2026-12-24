/** Lecture des libellés pour les conversations : identifiants effectifs, priorité et couleur. */
import { computeLabelHeat, resolveLabelColor, type HeatSettings, type Id, type LabelColorInfo, type Priority } from '@courrier/shared';
import { prep, type Db } from '../db/index';

interface LabelRow {
  id: Id;
  color_mode: 'manual' | 'auto';
  color: string;
  priority: Priority;
  position: number;
  view_score: number;
  view_score_at: string | null;
}

export type LabelInfo = LabelColorInfo & { id: Id };

/**
 * Couleur et priorité de chaque libellé. Pour un libellé en couleur automatique, seule la part « consultations »
 * de la chaleur est comptée ici ; le module Libellés pourra fournir la chaleur complète (`ConversationService.labelInfos`).
 */
export function loadLabelInfos(db: Db, heatSettings: HeatSettings, now: number): Map<Id, LabelInfo> {
  const rows = prep(db, 'SELECT id, color_mode, color, priority, position, view_score, view_score_at FROM labels').all() as LabelRow[];
  return new Map(
    rows.map((r) => {
      const heat = computeLabelHeat([], { score: r.view_score, at: r.view_score_at ? Date.parse(r.view_score_at) : null }, heatSettings, now);
      return [
        r.id,
        {
          id: r.id,
          priority: r.priority,
          position: r.position,
          effectiveColor: resolveLabelColor({ colorMode: r.color_mode, color: r.color, heat, heatSettings }),
        },
      ];
    }),
  );
}

/** Libellés effectifs par conversation : ceux posés sur elle et ceux posés sur ses messages (hors corbeille). */
export function loadConversationLabels(db: Db, conversationIds: Id[]): Map<Id, Set<Id>> {
  const out = new Map<Id, Set<Id>>();
  if (conversationIds.length === 0) return out;
  const rows = prep(
    db,
    `WITH ids(id) AS (SELECT value FROM json_each(?))
     SELECT cl.conversation_id AS c, cl.label_id AS l FROM conversation_labels cl JOIN ids ON ids.id = cl.conversation_id
     UNION
     SELECT m.conversation_id, ml.label_id FROM message_labels ml JOIN messages m ON m.id = ml.message_id JOIN ids ON ids.id = m.conversation_id
       JOIN folders f ON f.id = m.folder_id WHERE f.role NOT IN ('trash', 'spam')`,
  ).all(JSON.stringify(conversationIds)) as Array<{ c: Id; l: Id }>;
  for (const r of rows) {
    let set = out.get(r.c);
    if (!set) out.set(r.c, (set = new Set()));
    set.add(r.l);
  }
  return out;
}

export function loadMessageLabels(db: Db, messageIds: Id[]): Map<Id, Id[]> {
  const out = new Map<Id, Id[]>();
  if (messageIds.length === 0) return out;
  const rows = prep(
    db,
    'SELECT ml.message_id AS m, ml.label_id AS l FROM message_labels ml JOIN labels l ON l.id = ml.label_id WHERE ml.message_id IN (SELECT value FROM json_each(?)) ORDER BY l.position',
  ).all(JSON.stringify(messageIds)) as Array<{ m: Id; l: Id }>;
  for (const r of rows) {
    const list = out.get(r.m);
    if (list) list.push(r.l);
    else out.set(r.m, [r.l]);
  }
  return out;
}
