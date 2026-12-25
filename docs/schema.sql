-- Courrier — schéma SQLite de référence.
-- Le serveur l'applique par migrations (server/src/db). On peut ajouter colonnes et index
-- au besoin, en gardant ces noms et cette sémantique, et en tenant ce fichier à jour.
-- Dates : texte ISO 8601 UTC. Booléens : 0/1. Listes et objets : JSON en texte.

CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);          -- version du schéma, hachage du mot de passe, clés VAPID…
CREATE TABLE settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL); -- 'display' | 'heat' | 'notifications' | 'sync'
CREATE TABLE sessions (id_hash TEXT PRIMARY KEY, created_at TEXT NOT NULL, expires_at TEXT NOT NULL, user_agent TEXT);

CREATE TABLE accounts (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,                   -- peut revenir : une adresse dont le courrier se répartit entre deux serveurs
  display_name TEXT NOT NULL,
  label TEXT NOT NULL,
  color TEXT NOT NULL,
  provider_id TEXT,
  imap_host TEXT NOT NULL, imap_port INTEGER NOT NULL, imap_security TEXT NOT NULL,
  smtp_host TEXT NOT NULL, smtp_port INTEGER NOT NULL, smtp_security TEXT NOT NULL,
  imap_allow_invalid_cert INTEGER NOT NULL DEFAULT 0, -- certificat auto-signé accepté (ServerEndpoint.allowInvalidCert)
  smtp_allow_invalid_cert INTEGER NOT NULL DEFAULT 0,
  username TEXT NOT NULL,
  auth_kind TEXT NOT NULL,
  secret_enc TEXT NOT NULL,              -- mot de passe chiffré AES-256-GCM
  enabled INTEGER NOT NULL DEFAULT 1,
  signature TEXT,
  sync_days INTEGER NOT NULL DEFAULT 90,
  state TEXT NOT NULL DEFAULT 'idle',
  last_sync_at TEXT,
  last_error TEXT,
  initial_sync_done INTEGER NOT NULL DEFAULT 0,
  position INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  UNIQUE (email, imap_host)
);

CREATE TABLE folders (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'other',    -- FolderRole
  role_locked INTEGER NOT NULL DEFAULT 0, -- rôle fixé à la main
  sync_enabled INTEGER NOT NULL DEFAULT 0,
  uid_validity TEXT,
  uid_next INTEGER,
  highest_modseq TEXT,
  total INTEGER NOT NULL DEFAULT 0,      -- nombre de messages côté serveur (EXISTS) à la dernière synchro
  last_sync_at TEXT,
  UNIQUE (account_id, path)
);

CREATE TABLE conversations (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,                   -- titre automatique
  custom_title TEXT,                     -- titre choisi par l'utilisateur
  norm_subject TEXT NOT NULL DEFAULT '',
  identity TEXT NOT NULL DEFAULT 'thread', -- thread | rule | manual
  priority INTEGER,                      -- explicite, sinon NULL
  color_mode TEXT NOT NULL DEFAULT 'inherit',
  color TEXT,
  pinned INTEGER NOT NULL DEFAULT 0,
  muted INTEGER NOT NULL DEFAULT 0,
  view_score REAL NOT NULL DEFAULT 0,    -- consultations, décroissance exponentielle (shared/heat.ts)
  view_score_at TEXT,
  view_count INTEGER NOT NULL DEFAULT 0,
  last_viewed_at TEXT,
  -- agrégats tenus à jour par organizer/
  message_count INTEGER NOT NULL DEFAULT 0,
  unread_count INTEGER NOT NULL DEFAULT 0,
  last_message_at TEXT,
  last_incoming_at TEXT,
  in_inbox INTEGER NOT NULL DEFAULT 0,
  in_archive INTEGER NOT NULL DEFAULT 0, -- au moins une copie dans un dossier d'archive (ou « Tous les messages »)
  in_trash INTEGER NOT NULL DEFAULT 0,
  in_spam INTEGER NOT NULL DEFAULT 0,
  live INTEGER NOT NULL DEFAULT 1,       -- 0 : ne contient plus que des messages en corbeille ou en indésirables
  has_sent INTEGER NOT NULL DEFAULT 0,
  has_attachments INTEGER NOT NULL DEFAULT 0,
  flagged INTEGER NOT NULL DEFAULT 0,
  snippet TEXT NOT NULL DEFAULT '',
  last_from_json TEXT,
  last_direction TEXT,
  participants_json TEXT NOT NULL DEFAULT '[]',
  account_ids_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL
);
CREATE INDEX conversations_last ON conversations (last_message_at DESC);
CREATE INDEX conversations_inbox ON conversations (in_inbox, last_message_at DESC);

CREATE TABLE messages (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  folder_id TEXT NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
  uid INTEGER NOT NULL,                  -- négatif : provisoire (déplacement ou envoi en attente de l'UID du serveur)
  conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
  conversation_locked INTEGER NOT NULL DEFAULT 0, -- rattaché à la main : ne plus déplacer
  message_id TEXT,                       -- en-tête Message-ID, sans chevrons
  in_reply_to TEXT,
  refs_json TEXT NOT NULL DEFAULT '[]',
  subject TEXT NOT NULL DEFAULT '',
  norm_subject TEXT NOT NULL DEFAULT '',
  from_name TEXT, from_addr TEXT NOT NULL DEFAULT '',
  to_json TEXT NOT NULL DEFAULT '[]',
  cc_json TEXT NOT NULL DEFAULT '[]',
  bcc_json TEXT NOT NULL DEFAULT '[]',
  reply_to_json TEXT NOT NULL DEFAULT '[]',
  date TEXT NOT NULL,
  size INTEGER NOT NULL DEFAULT 0,
  seen INTEGER NOT NULL DEFAULT 0,
  flagged INTEGER NOT NULL DEFAULT 0,
  answered INTEGER NOT NULL DEFAULT 0,
  draft INTEGER NOT NULL DEFAULT 0,
  direction TEXT NOT NULL DEFAULT 'in',  -- in | out
  snippet TEXT NOT NULL DEFAULT '',
  has_attachments INTEGER NOT NULL DEFAULT 0,
  attachments_json TEXT NOT NULL DEFAULT '[]',
  body_text TEXT,
  body_html TEXT,                        -- HTML d'origine : assaini à la lecture, jamais renvoyé tel quel
  body_fetched INTEGER NOT NULL DEFAULT 0, -- 1 : corps complet en cache (sinon body_text = extrait)
  parts_json TEXT NOT NULL DEFAULT '{}', -- { text: [...], html: [...] } : parties MIME du corps ({ part, encoding, charset, size })
  preview_done INTEGER NOT NULL DEFAULT 0, -- aperçu texte déjà tenté en arrière-plan
  gm_msgid TEXT,
  gm_thrid TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (folder_id, uid)
);
CREATE INDEX messages_conversation ON messages (conversation_id, date);
CREATE INDEX messages_message_id ON messages (message_id);
CREATE INDEX messages_folder_date ON messages (folder_id, date DESC);
CREATE INDEX messages_date ON messages (date DESC);
CREATE INDEX messages_norm_subject ON messages (norm_subject);
CREATE INDEX messages_gm_thrid ON messages (account_id, gm_thrid);

-- Identifiants cités par chaque message (In-Reply-To + References), pour retrouver les fils dans les deux sens.
CREATE TABLE message_refs (
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  ref TEXT NOT NULL,                     -- Message-ID cité, sans chevrons
  PRIMARY KEY (message_id, ref)
) WITHOUT ROWID;
CREATE INDEX message_refs_ref ON message_refs (ref);

-- Recherche plein texte (sujet, interlocuteurs, corps). rowid = messages.rowid.
CREATE VIRTUAL TABLE messages_fts USING fts5 (subject, people, body, tokenize = 'unicode61 remove_diacritics 2');

CREATE TABLE labels (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  description TEXT,
  color_mode TEXT NOT NULL DEFAULT 'manual', -- manual | auto
  color TEXT NOT NULL,
  priority INTEGER NOT NULL DEFAULT 2,
  pinned INTEGER NOT NULL DEFAULT 0,
  position INTEGER NOT NULL DEFAULT 0,
  notify_json TEXT,                      -- NotifyOverride ou NULL
  view_score REAL NOT NULL DEFAULT 0,
  view_score_at TEXT,
  view_count INTEGER NOT NULL DEFAULT 0,
  last_viewed_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE conversation_labels (
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  label_id TEXT NOT NULL REFERENCES labels(id) ON DELETE CASCADE,
  source TEXT NOT NULL DEFAULT 'manual', -- manual | rule
  rule_id TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (conversation_id, label_id)
);
CREATE INDEX conversation_labels_label ON conversation_labels (label_id);

CREATE TABLE message_labels (
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  label_id TEXT NOT NULL REFERENCES labels(id) ON DELETE CASCADE,
  source TEXT NOT NULL DEFAULT 'manual',
  rule_id TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (message_id, label_id)
);
CREATE INDEX message_labels_label ON message_labels (label_id);

CREATE TABLE rules (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  conditions_json TEXT NOT NULL,         -- RuleConditions
  target_json TEXT NOT NULL,             -- RuleTarget
  actions_json TEXT NOT NULL DEFAULT '{}',
  position INTEGER NOT NULL DEFAULT 0,
  match_count INTEGER NOT NULL DEFAULT 0,
  last_matched_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE drafts (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  to_json TEXT NOT NULL DEFAULT '[]',
  cc_json TEXT NOT NULL DEFAULT '[]',
  bcc_json TEXT NOT NULL DEFAULT '[]',
  subject TEXT NOT NULL DEFAULT '',
  body_text TEXT NOT NULL DEFAULT '',
  body_html TEXT,
  reply_mode TEXT,
  related_message_id TEXT,
  conversation_id TEXT,
  status TEXT NOT NULL DEFAULT 'draft',  -- draft | sending | error
  error TEXT,
  origin TEXT NOT NULL DEFAULT 'local',  -- local | remote
  remote_message_id TEXT,                -- copie dans le dossier Brouillons du compte (messages.id)
  in_reply_to TEXT,                      -- en-têtes de réponse (Message-ID sans chevrons)
  refs_json TEXT NOT NULL DEFAULT '[]',
  remote_dirty INTEGER NOT NULL DEFAULT 0, -- 1 : modifié ici, copie distante à mettre à jour
  body_loaded INTEGER NOT NULL DEFAULT 1, -- 0 : brouillon distant dont le corps n'a pas encore été récupéré
  updated_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX drafts_conversation ON drafts (conversation_id);

CREATE TABLE draft_attachments (
  id TEXT PRIMARY KEY,
  draft_id TEXT NOT NULL REFERENCES drafts(id) ON DELETE CASCADE,
  filename TEXT NOT NULL,
  content_type TEXT NOT NULL,
  size INTEGER NOT NULL,
  path TEXT NOT NULL                     -- fichier sous data/attachments/
);

-- Brouillons locaux envoyés ou jetés : si leur copie distante réapparaît à la synchro, elle est supprimée du serveur.
CREATE TABLE draft_tombstones (draft_id TEXT PRIMARY KEY, created_at TEXT NOT NULL);

CREATE TABLE contacts (
  address TEXT PRIMARY KEY,
  name TEXT,
  count_in INTEGER NOT NULL DEFAULT 0,
  count_out INTEGER NOT NULL DEFAULT 0,
  last_seen_at TEXT
);

CREATE TABLE view_events (               -- journal brut des consultations (statistiques)
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  target_kind TEXT NOT NULL,             -- conversation | label
  target_id TEXT NOT NULL,
  at TEXT NOT NULL
);

CREATE TABLE push_subscriptions (endpoint TEXT PRIMARY KEY, keys_json TEXT NOT NULL, user_agent TEXT, created_at TEXT NOT NULL);

CREATE TABLE notifications (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  priority INTEGER NOT NULL,
  sound INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE api_tokens (id TEXT PRIMARY KEY, name TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, scopes_json TEXT NOT NULL, created_at TEXT NOT NULL, last_used_at TEXT);

CREATE TABLE webhooks (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  url TEXT NOT NULL,
  events_json TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  label_ids_json TEXT NOT NULL DEFAULT '[]',
  min_priority INTEGER,
  secret_enc TEXT,
  last_status_json TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE external_links (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  app TEXT NOT NULL,
  kind TEXT NOT NULL,
  external_id TEXT NOT NULL,
  title TEXT,
  url TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX external_links_ext ON external_links (app, kind, external_id);

CREATE TABLE external_actions (id TEXT PRIMARY KEY, name TEXT NOT NULL, app TEXT NOT NULL, url TEXT NOT NULL, icon TEXT, enabled INTEGER NOT NULL DEFAULT 1, position INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);

-- ───────────── Migration 2 : organisation, recherche, notifications ─────────────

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
