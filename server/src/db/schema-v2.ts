/**
 * Migration 2 : règles, libellés, recherche plein texte, notifications.
 * Même texte que la fin de docs/schema.sql (un test compare les deux).
 */
export const SCHEMA_V2 = `-- ───────────── Migration 2 : organisation, recherche, notifications ─────────────

-- Messages retenus par chaque règle : sait qui a posé quoi, évite de rejouer deux fois une action.
CREATE TABLE rule_matches (
  rule_id TEXT NOT NULL REFERENCES rules(id) ON DELETE CASCADE,
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (rule_id, message_id)
) WITHOUT ROWID;
CREATE INDEX rule_matches_message ON rule_matches (message_id);

-- Règles à réévaluer pour un message : corps pas encore connu, ou message en corbeille ou en indésirables.
CREATE TABLE rule_pending (
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  rule_id TEXT NOT NULL REFERENCES rules(id) ON DELETE CASCADE,
  PRIMARY KEY (message_id, rule_id)
) WITHOUT ROWID;
CREATE INDEX rule_pending_rule ON rule_pending (rule_id);

-- Libellés posés par règle puis retirés à la main : aucune règle ne les repose, jusqu'à un ajout manuel.
CREATE TABLE conversation_label_exclusions (
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  label_id TEXT NOT NULL REFERENCES labels(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (conversation_id, label_id)
) WITHOUT ROWID;
CREATE TABLE message_label_exclusions (
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  label_id TEXT NOT NULL REFERENCES labels(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (message_id, label_id)
) WITHOUT ROWID;

-- D'où vient conversations.priority. 'manual' : choix de l'utilisateur (même NULL), aucune règle n'y touche.
CREATE TABLE priority_origins (
  conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
  source TEXT NOT NULL,                  -- manual | rule
  rule_id TEXT
);

-- Règle désactivée par le serveur (expression régulière trop lente) : raison affichée à l'utilisateur.
CREATE TABLE rule_errors (rule_id TEXT PRIMARY KEY REFERENCES rules(id) ON DELETE CASCADE, message TEXT NOT NULL);

-- Courriers déjà soumis à la décision de notification (Message-ID, à défaut identifiant local).
CREATE TABLE notified (key TEXT PRIMARY KEY, created_at TEXT NOT NULL) WITHOUT ROWID;

CREATE INDEX view_events_at ON view_events (at);
CREATE INDEX notifications_created ON notifications (created_at);

-- Texte indexé de chaque message ; doc = messages.rowid. Les ligatures sont ouvertes (« cœur » se trouve avec « coeur »).
CREATE VIEW messages_search AS SELECT
  m.rowid AS doc,
  replace(replace(m.subject, 'œ', 'oe'), 'Œ', 'OE') AS subject,
  coalesce(m.from_name, '') || ' ' || m.from_addr
    || ' ' || coalesce((SELECT group_concat(coalesce(json_extract(j.value, '$.name'), '') || ' ' || coalesce(json_extract(j.value, '$.address'), ''), ' ') FROM json_each(m.to_json) j), '')
    || ' ' || coalesce((SELECT group_concat(coalesce(json_extract(j.value, '$.name'), '') || ' ' || coalesce(json_extract(j.value, '$.address'), ''), ' ') FROM json_each(m.cc_json) j), '') AS people,
  replace(replace(substr(coalesce(m.body_text, m.snippet), 1, 200000), 'œ', 'oe'), 'Œ', 'OE') AS body
FROM messages m;

CREATE TRIGGER messages_fts_insert AFTER INSERT ON messages BEGIN
  INSERT INTO messages_fts (rowid, subject, people, body) SELECT doc, subject, people, body FROM messages_search WHERE doc = new.rowid;
END;
CREATE TRIGGER messages_fts_update AFTER UPDATE OF subject, from_name, from_addr, to_json, cc_json, body_text, snippet ON messages
WHEN old.body_text IS NOT new.body_text OR old.snippet IS NOT new.snippet OR old.subject IS NOT new.subject
  OR old.from_name IS NOT new.from_name OR old.from_addr IS NOT new.from_addr OR old.to_json IS NOT new.to_json OR old.cc_json IS NOT new.cc_json
BEGIN
  UPDATE messages_fts SET (subject, people, body) = (SELECT subject, people, body FROM messages_search WHERE doc = new.rowid) WHERE rowid = new.rowid;
END;
CREATE TRIGGER messages_fts_delete AFTER DELETE ON messages BEGIN
  DELETE FROM messages_fts WHERE rowid = old.rowid;
END;

-- Courrier déjà présent.
INSERT INTO messages_fts (rowid, subject, people, body) SELECT doc, subject, people, body FROM messages_search;
INSERT INTO priority_origins (conversation_id, source) SELECT id, 'manual' FROM conversations WHERE priority IS NOT NULL;
`;
