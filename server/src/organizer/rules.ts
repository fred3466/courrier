/**
 * Règles : alimentent libellés et conversations à chaque courrier, dans la transaction d'ingestion.
 *
 * Choix de comportement (voir aussi origins.ts et server/README.md) :
 * - Corbeille et indésirables ne sont évalués que si le message en sort.
 * - « Marquer lu » et « archiver » ne s'exécutent qu'à l'arrivée en direct ou sur demande (`apply`) : jamais pendant une
 *   synchro initiale, ni quand le corps n'est connu qu'après coup (le message est peut-être déjà sous les yeux de l'utilisateur).
 * - Modifier les conditions retire ce que la règle seule avait posé sur des messages qui ne correspondent plus.
 */
import {
  stripSubjectPrefixes,
  suggestRuleFromMessage,
  validateRuleConditions,
  type Address,
  type FolderRole,
  type Id,
  type Priority,
  type Rule,
  type RuleActions,
  type RuleConditions,
  type RuleFacts,
  type RuleInput,
  type RulePreview,
  type RuleTarget,
} from '@courrier/shared';
import type { AppContext } from '../context';
import { prep } from '../db/index';
import { fromOf, type MessageRow } from '../db/rows';
import { invalid, notFound } from '../errors';
import { asObject, optBool, optEnum, optInt, optString, reqString, type Dict } from '../http/validate';
import { chunk, errorMessage, newId, parseJson, pauseUnless, toIso } from '../util';
import { isDiscarded, targetedByRule } from './aggregates';
import { isConversationLabelRefused, putRuleLabel, putRulePriority, withdrawRule } from './origins';
import { probeRegex, RuleTooSlow, safeMatch } from './safe-match';
import { createConversation } from './threads';
import type { OrganizerStep, Touched } from './types';

interface RuleRow {
  id: Id;
  name: string;
  enabled: number;
  conditions_json: string;
  target_json: string;
  actions_json: string;
  position: number;
  last_matched_at: string | null;
  created_at: string;
}

interface LiveRule {
  id: Id;
  name: string;
  enabled: boolean;
  conditions: RuleConditions;
  target: RuleTarget;
  actions: RuleActions;
  position: number;
  usesBody: boolean;
}

type Subject = Pick<
  MessageRow,
  | 'id' | 'account_id' | 'conversation_id' | 'conversation_locked' | 'message_id' | 'in_reply_to' | 'refs_json' | 'from_name' | 'from_addr' | 'to_json'
  | 'cc_json' | 'subject' | 'snippet' | 'body_text' | 'body_fetched' | 'has_attachments' | 'direction' | 'date'
> & { role: FolderRole };

interface Evaluation {
  row: Subject;
  matched: LiveRule[];
}

type Mode = 'live' | 'initial' | 'late' | 'explicit';
type Watch = (ids: Iterable<Id>) => void;

const columns = (body: boolean): string => `m.id, m.account_id, m.conversation_id, m.conversation_locked, m.message_id, m.in_reply_to, m.refs_json, m.from_name,
  m.from_addr, m.to_json, m.cc_json, m.subject, m.snippet, ${body ? 'm.body_text' : 'NULL AS body_text'}, m.body_fetched, m.has_attachments, m.direction, m.date, f.role`;

const APPLY_CHUNK = 400;
const SAMPLE_SIZE = 5;
/** Dépassements de temps tolérés (machine chargée) avant de désactiver une règle. */
const MAX_SLOW = 3;
const FIELDS = ['from', 'to', 'cc'] as const;

const pause = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

function factsOf(row: Subject): RuleFacts {
  return {
    accountId: row.account_id,
    from: fromOf(row),
    to: parseJson<Address[]>(row.to_json, []),
    cc: parseJson<Address[]>(row.cc_json, []),
    subject: row.subject,
    text: row.body_text ?? row.snippet,
    hasAttachments: !!row.has_attachments,
  };
}

const usesBody = (c: RuleConditions): boolean => !!c.body?.contains.trim();

export class RuleService {
  private cache: LiveRule[] | null = null;
  private readonly evaluated = new Map<Id, Evaluation>();
  private readonly slow = new Map<Id, number>();
  private queue: { markRead: Set<Id>; archive: Set<Id> } = { markRead: new Set(), archive: new Set() };
  /** Messages qu'une règle vient de décider de marquer lus ou d'archiver. */
  private readonly quiet = new Map<Id, { read: boolean; archived: boolean }>();
  private work: Promise<void> = Promise.resolve();
  private readonly abort = new AbortController();

  constructor(private readonly ctx: AppContext) {
    ctx.organizer.addResolver((id) => this.resolve(id));
    ctx.organizer.addStep((event, touched) => this.step(event, touched));
  }

  // ───────────── Lecture ─────────────

  private live(): LiveRule[] {
    this.cache ??= (prep(this.ctx.db, 'SELECT * FROM rules ORDER BY position, created_at').all() as RuleRow[]).map((r) => {
      const conditions = parseJson<RuleConditions>(r.conditions_json, { match: 'all' });
      return {
        id: r.id,
        name: r.name,
        enabled: !!r.enabled,
        conditions,
        target: parseJson<RuleTarget>(r.target_json, { kind: 'conversation', conversationId: null }),
        actions: parseJson<RuleActions>(r.actions_json, {}),
        position: r.position,
        usesBody: usesBody(conditions),
      };
    });
    return this.cache;
  }

  private find(id: Id): LiveRule {
    const rule = this.live().find((r) => r.id === id);
    if (!rule) throw notFound('Règle');
    return rule;
  }

  invalidate(): void {
    this.cache = null;
  }

  /** Règles dont ce libellé est la cible. */
  targeting(labelId: Id): Id[] {
    return this.live().filter((r) => r.target.kind === 'label' && r.target.labelId === labelId).map((r) => r.id);
  }

  list(): Rule[] {
    const { db } = this.ctx;
    // Un courrier présent en plusieurs copies compte une fois.
    const counts = new Map(
      (
        prep(db, 'SELECT rm.rule_id AS id, COUNT(DISTINCT COALESCE(m.message_id, m.id)) AS n FROM rule_matches rm JOIN messages m ON m.id = rm.message_id GROUP BY rm.rule_id').all() as Array<{ id: Id; n: number }>
      ).map((r) => [r.id, r.n]),
    );
    const errors = new Map((prep(db, 'SELECT rule_id AS id, message FROM rule_errors').all() as Array<{ id: Id; message: string }>).map((r) => [r.id, r.message]));
    return (prep(db, 'SELECT * FROM rules ORDER BY position, created_at').all() as RuleRow[]).map((r) => {
      const error = errors.get(r.id);
      return {
        id: r.id,
        name: r.name,
        enabled: !!r.enabled,
        conditions: parseJson<RuleConditions>(r.conditions_json, { match: 'all' }),
        target: parseJson<RuleTarget>(r.target_json, { kind: 'conversation', conversationId: null }),
        actions: parseJson<RuleActions>(r.actions_json, {}),
        position: r.position,
        matchCount: counts.get(r.id) ?? 0,
        ...(r.last_matched_at ? { lastMatchedAt: r.last_matched_at } : {}),
        createdAt: r.created_at,
        ...(error ? { error } : {}),
      };
    });
  }

  get(id: Id): Rule {
    const rule = this.list().find((r) => r.id === id);
    if (!rule) throw notFound('Règle');
    return rule;
  }

  // ───────────── Évaluation ─────────────

  private load(id: Id): Subject | undefined {
    return prep(this.ctx.db, `SELECT ${columns(true)} FROM messages m JOIN folders f ON f.id = m.folder_id WHERE m.id = ?`).get(id) as Subject | undefined;
  }

  private test(rule: LiveRule, facts: RuleFacts): boolean {
    try {
      return safeMatch(rule.conditions, facts);
    } catch (err) {
      if (!(err instanceof RuleTooSlow)) throw err;
      const n = (this.slow.get(rule.id) ?? 0) + 1;
      this.slow.set(rule.id, n);
      this.ctx.log.warn({ rule: rule.id, n }, 'règle interrompue : expression trop lente');
      if (n >= MAX_SLOW) {
        prep(this.ctx.db, 'UPDATE rules SET enabled = 0 WHERE id = ?').run(rule.id);
        prep(this.ctx.db, 'INSERT INTO rule_errors VALUES (?, ?) ON CONFLICT(rule_id) DO UPDATE SET message = excluded.message').run(rule.id, `Règle désactivée. ${err.message}`);
        rule.enabled = false;
        this.invalidate();
      }
      return false;
    }
  }

  /** Le corps, encore inconnu ou partiel, peut-il encore faire correspondre la règle ? */
  private awaitsBody(rule: LiveRule, row: Subject, facts: RuleFacts): boolean {
    if (!rule.usesBody || row.body_fetched) return false;
    const { body: _body, ...rest } = rule.conditions;
    if (rule.conditions.match === 'any') return true;
    return validateRuleConditions(rest).length > 0 || this.test({ ...rule, conditions: rest }, facts);
  }

  private evaluate(row: Subject): Evaluation {
    const matched: LiveRule[] = [];
    const defer = (rule: LiveRule): void => void prep(this.ctx.db, 'INSERT OR IGNORE INTO rule_pending VALUES (?, ?)').run(row.id, rule.id);
    const facts = factsOf(row);
    for (const rule of this.live()) {
      if (!rule.enabled) continue;
      if (isDiscarded(row.role)) defer(rule);
      else if (this.test(rule, facts)) matched.push(rule);
      else if (this.awaitsBody(rule, row, facts)) defer(rule);
    }
    return { row, matched };
  }

  /** §6, étape 1 : première règle de cible conversation qui correspond, sauf réponse à un message regroupé à la main. */
  private resolve(messageId: Id): Id | null {
    if (!this.live().some((r) => r.enabled)) return null;
    const row = this.load(messageId);
    if (!row) return null;
    const evaluation = this.evaluate(row);
    this.evaluated.set(messageId, evaluation);
    const rule = evaluation.matched.find((r) => r.target.kind === 'conversation');
    if (!rule || this.followsHandMade(row)) return null;
    return this.conversationOf(rule);
  }

  /** Conversation d'une règle ; recréée si elle a disparu. */
  private conversationOf(rule: LiveRule): Id | null {
    if (rule.target.kind !== 'conversation') return null;
    const { db } = this.ctx;
    const id = rule.target.conversationId;
    if (id && prep(db, 'SELECT 1 FROM conversations WHERE id = ?').get(id)) return id;
    const created = createConversation(db, rule.name, '', 'rule', rule.target.title?.trim() || rule.name);
    rule.target = { kind: 'conversation', conversationId: created };
    prep(db, 'UPDATE rules SET target_json = ? WHERE id = ?').run(JSON.stringify(rule.target), rule.id);
    return created;
  }

  /** Autre copie, ou réponse la plus proche connue, d'un courrier regroupé à la main. */
  private followsHandMade(row: Subject): boolean {
    const refs = parseJson<string[]>(row.refs_json, []);
    const known = prep(
      this.ctx.db,
      `SELECT MAX(m.conversation_locked OR c.identity = 'manual') AS held FROM messages m JOIN conversations c ON c.id = m.conversation_id
       WHERE m.message_id = ? AND m.id <> ?`,
    );
    for (const ref of [row.message_id, row.in_reply_to, ...refs.reverse()].slice(0, 60)) {
      if (!ref) continue;
      const { held } = known.get(ref, row.id) as { held: number | null };
      if (held !== null) return !!held;
    }
    return false;
  }

  private step(event: Parameters<OrganizerStep>[0], touched: Touched): void {
    if (event.type === 'ingested') {
      const evaluations = event.messageIds.map((id) => this.evaluated.get(id)).filter((e): e is Evaluation => !!e && e.matched.length > 0);
      this.evaluated.clear();
      if (evaluations.length === 0) return;
      const fresh = evaluations.map((e) => ({ ...e, row: this.load(e.row.id) ?? e.row }));
      const before = this.ctx.journal.snapshot(fresh.map((e) => e.row.conversation_id ?? ''));
      for (const e of fresh) this.applyAll(e, event.options.initialSync ? 'initial' : 'live', touched, () => {});
      this.ctx.journal.record(before, before.keys());
    } else if (event.type === 'changed' && event.reason !== 'flags') this.retryPending(event.messageIds, touched);
  }

  /** Corps enfin connu, ou message sorti de la corbeille : réévalue ce qui avait été mis en attente. */
  private retryPending(messageIds: Id[], touched: Touched): void {
    const { db, journal, organizer } = this.ctx;
    const pairs = prep(
      db,
      'SELECT message_id AS m, rule_id AS r FROM rule_pending WHERE message_id IN (SELECT value FROM json_each(?))',
    ).all(JSON.stringify(messageIds)) as Array<{ m: Id; r: Id }>;
    if (pairs.length === 0) return;
    const wanted = new Map<Id, Set<Id>>();
    for (const p of pairs) {
      const set = wanted.get(p.m);
      if (set) set.add(p.r);
      else wanted.set(p.m, new Set([p.r]));
    }
    const done = prep(db, 'DELETE FROM rule_pending WHERE message_id = ? AND rule_id = ?');
    const before = journal.snapshot([]);
    const watch: Watch = (ids) => {
      for (const [id, state] of journal.snapshot([...ids].filter((x) => !before.has(x)))) before.set(id, state);
    };
    const own: Touched = { updated: new Set(), removed: new Set() };
    for (const [messageId, ruleIds] of wanted) {
      const row = this.load(messageId);
      if (!row || isDiscarded(row.role)) continue;
      const facts = factsOf(row);
      const matched: LiveRule[] = [];
      for (const rule of this.live().filter((r) => ruleIds.has(r.id))) {
        const ok = rule.enabled && this.test(rule, facts);
        if (ok) matched.push(rule);
        if (ok || !this.awaitsBody(rule, row, facts)) done.run(messageId, rule.id);
      }
      if (matched.length === 0) continue;
      if (row.conversation_id) watch([row.conversation_id]);
      this.applyAll({ row, matched }, 'late', own, watch);
    }
    if (own.updated.size === 0) return;
    organizer.recompute([...own.updated], own);
    for (const id of own.updated) touched.updated.add(id);
    for (const id of own.removed) {
      touched.removed.add(id);
      touched.updated.delete(id);
    }
    journal.record(before, before.keys());
  }

  // ───────────── Effets ─────────────

  private applyAll(e: Evaluation, mode: Mode, touched: Touched, watch: Watch): void {
    for (const rule of e.matched) this.applyOne(rule, e.row, mode, touched, watch);
  }

  /** Effets d'une règle sur un message qui lui correspond. `row.conversation_id` est tenu à jour. */
  private applyOne(rule: LiveRule, row: Subject, mode: Mode, touched: Touched, watch: Watch): void {
    const { db } = this.ctx;
    const now = this.ctx.now();
    prep(db, 'INSERT OR IGNORE INTO rule_matches VALUES (?, ?, ?)').run(rule.id, row.id, toIso(now));
    prep(db, "UPDATE rules SET last_matched_at = MAX(COALESCE(last_matched_at, ''), ?) WHERE id = ?").run(row.date, rule.id);
    const { target, actions } = rule;
    if (target.kind === 'conversation' && (mode === 'late' || mode === 'explicit')) {
      const id = this.conversationOf(rule);
      if (id && id !== row.conversation_id && !this.isHeld(row, rule)) {
        this.ctx.grouping.move([row.id], id, touched, watch);
        row.conversation_id = id;
      }
    }
    const conversationId = row.conversation_id;
    if (!conversationId) return;
    if (target.kind === 'label') {
      if (target.scope === 'conversation') putRuleLabel(db, 'conversation', conversationId, target.labelId, rule.id, now);
      else if (!isConversationLabelRefused(db, conversationId, target.labelId)) putRuleLabel(db, 'message', row.id, target.labelId, rule.id, now);
    }
    if (actions.setPriority !== undefined) putRulePriority(db, conversationId, actions.setPriority, rule.id);
    touched.updated.add(conversationId);
    if ((mode === 'live' || mode === 'explicit') && row.direction === 'in') {
      if (actions.markRead) this.queue.markRead.add(row.id);
      if (actions.archive && row.role === 'inbox') this.queue.archive.add(row.id);
      if (mode === 'live' && (actions.markRead || actions.archive)) {
        const prev = this.quiet.get(row.id);
        this.quiet.set(row.id, { read: !!prev?.read || !!actions.markRead, archived: !!prev?.archived || !!actions.archive });
      }
    }
  }

  /** Message que cette règle ne doit pas déplacer : regroupé à la main, ou déjà pris par une règle qui passe avant. */
  private isHeld(row: Subject, rule: LiveRule): boolean {
    if (row.conversation_locked) return true;
    const { db } = this.ctx;
    const c = prep(db, 'SELECT identity FROM conversations WHERE id = ?').get(row.conversation_id) as { identity: string } | undefined;
    if (c?.identity === 'manual') return true;
    return this.live().some(
      (r) =>
        r.enabled && r.position < rule.position && r.target.kind === 'conversation' && r.target.conversationId === row.conversation_id &&
        !!prep(db, 'SELECT 1 FROM rule_matches WHERE rule_id = ? AND message_id = ?').get(r.id, row.id),
    );
  }

  /** Ce que des règles viennent de décider pour ce message, avant `flushActions` ; sert aux notifications. */
  handled(messageId: Id): { read: boolean; archived: boolean } | undefined {
    return this.quiet.get(messageId);
  }

  /** Après validation : lance « marquer lu » et « archiver » en arrière-plan, par lots. */
  flushActions(): void {
    this.quiet.clear();
    const { markRead, archive } = this.queue;
    if (markRead.size + archive.size === 0 || this.abort.signal.aborted) return;
    this.queue = { markRead: new Set(), archive: new Set() };
    this.work = this.work.then(async () => {
      if (markRead.size) await this.perform([...markRead], 'markRead');
      if (archive.size) await this.perform([...archive], 'archive');
    });
  }

  private async perform(ids: Id[], action: 'markRead' | 'archive'): Promise<void> {
    for (let attempt = 0; attempt < 2 && !this.abort.signal.aborted; attempt++) {
      try {
        await this.ctx.actions.onMessages(ids, action);
        return;
      } catch (err) {
        this.ctx.log.warn({ action, count: ids.length, attempt, err: errorMessage(err) }, 'action de règle refusée par le serveur de courrier');
        if (attempt === 0) await pauseUnless(this.abort.signal, this.ctx.config.tuning.ruleActionRetryMs);
      }
    }
  }


  stop(): void {
    this.abort.abort();
  }

  /** Attend la fin des actions en cours (arrêt, tests). */
  async idle(): Promise<void> {
    await this.work;
  }

  // ───────────── Édition ─────────────

  private parseConditions(raw: unknown): RuleConditions {
    const o = asObject(raw);
    const out: RuleConditions = { match: optEnum(o, 'match', ['all', 'any'] as const, 'combinaison') ?? 'all' };
    const strings = (d: Dict, key: string, label: string, max: number): string[] => {
      const v = d[key];
      if (!Array.isArray(v) || v.length > 200 || v.some((x) => typeof x !== 'string' || x.length > max)) throw invalid(`Champ « ${label} » invalide.`);
      return [...new Set((v as string[]).map((x) => x.trim()).filter(Boolean))];
    };
    if (o.participants) {
      const p = asObject(o.participants);
      const fields = p.fields === undefined ? [...FIELDS] : strings(p, 'fields', 'champs', 10);
      if (fields.some((f) => !(FIELDS as readonly string[]).includes(f))) throw invalid('Champ « champs » invalide.');
      const values = strings(p, 'values', 'interlocuteurs', 320);
      if (values.some((v) => v.split('*').length > 4)) throw invalid('Trois « * » au plus par adresse.');
      if (values.length) out.participants = { values, fields: fields as Array<(typeof FIELDS)[number]>, mode: optEnum(p, 'mode', ['any', 'all'] as const, 'mode') ?? 'any' };
    }
    if (o.subject) {
      const s = asObject(o.subject);
      const mode = optEnum(s, 'mode', ['contains', 'equals', 'variant', 'regex'] as const, 'comparaison du sujet') ?? 'contains';
      const value = optString(s, 'value', 'sujet', mode === 'regex' ? 300 : 1000) ?? '';
      if (s.threshold !== undefined && s.threshold !== null && typeof s.threshold !== 'number') throw invalid('Champ « seuil » invalide.');
      if (value.trim()) out.subject = { mode, value, ...(typeof s.threshold === 'number' ? { threshold: s.threshold } : {}) };
    }
    if (o.body) {
      const contains = optString(asObject(o.body), 'contains', 'contenu', 1000)?.trim();
      if (contains) out.body = { contains };
    }
    if (o.accountIds) {
      const accountIds = strings(o, 'accountIds', 'comptes', 100);
      if (accountIds.length) out.accountIds = accountIds;
    }
    const hasAttachment = optBool(o, 'hasAttachment', 'pièce jointe');
    if (hasAttachment !== undefined) out.hasAttachment = hasAttachment;

    const errors = validateRuleConditions(out);
    if (errors.length) throw invalid(errors.join(' '), errors);
    if (out.subject?.mode === 'regex') {
      const samples = (prep(this.ctx.db, 'SELECT subject FROM messages ORDER BY date DESC LIMIT 100').all() as Array<{ subject: string }>).map((r) => r.subject);
      try {
        probeRegex(out.subject.value, samples);
      } catch (err) {
        if (err instanceof RuleTooSlow) throw invalid(err.message);
        throw err;
      }
    }
    return out;
  }

  private parseTarget(raw: unknown): RuleTarget {
    const o = asObject(raw);
    const kind = optEnum(o, 'kind', ['label', 'conversation'] as const, 'cible');
    if (kind === 'label') {
      const labelId = typeof o.labelId === 'string' ? o.labelId : '';
      if (!prep(this.ctx.db, 'SELECT 1 FROM labels WHERE id = ?').get(labelId)) throw invalid('Choisissez un libellé pour cette règle.');
      return { kind, labelId, scope: optEnum(o, 'scope', ['conversation', 'message'] as const, 'portée') ?? 'conversation' };
    }
    if (kind === 'conversation') {
      const conversationId = optString(o, 'conversationId', 'conversation') || null;
      if (conversationId && !prep(this.ctx.db, 'SELECT 1 FROM conversations WHERE id = ?').get(conversationId)) {
        throw invalid('La conversation visée par cette règle est introuvable.');
      }
      const title = optString(o, 'title', 'titre', 500)?.trim();
      return { kind, conversationId, ...(title ? { title } : {}) };
    }
    throw invalid('Choisissez ce que la règle alimente : un libellé ou une conversation.');
  }

  private parseActions(raw: unknown): RuleActions {
    if (raw === undefined || raw === null) return {};
    const o = asObject(raw);
    const setPriority = optInt(o, 'setPriority', 0, 4, 'priorité') as Priority | undefined;
    return {
      ...(setPriority !== undefined ? { setPriority } : {}),
      ...(optBool(o, 'markRead', 'marquer lu') ? { markRead: true } : {}),
      ...(optBool(o, 'archive', 'archiver') ? { archive: true } : {}),
    };
  }

  /** Conversation qu'une règle alimentera : créée au besoin, et désormais « par règle ». */
  private adopt(target: RuleTarget, ruleName: string, touched: Touched): RuleTarget {
    if (target.kind !== 'conversation') return target;
    const { db } = this.ctx;
    let id = target.conversationId;
    if (id) prep(db, "UPDATE conversations SET identity = 'rule' WHERE id = ?").run(id);
    else id = createConversation(db, ruleName, '', 'rule', target.title || ruleName);
    touched.updated.add(id);
    return { kind: 'conversation', conversationId: id };
  }

  /** La règle ne verse plus dans cette conversation : elle reste, telle quelle, façonnée par l'utilisateur. */
  private release(target: RuleTarget, touched: Touched, watch: Watch): void {
    if (target.kind !== 'conversation' || !target.conversationId) return;
    const { db } = this.ctx;
    const id = target.conversationId;
    if (!prep(db, 'SELECT 1 FROM conversations WHERE id = ?').get(id)) return;
    watch([id]);
    if (!targetedByRule(db, id)) prep(db, "UPDATE conversations SET identity = 'manual' WHERE id = ? AND identity = 'rule'").run(id);
    touched.updated.add(id);
  }

  /** Conversations où cette règle a posé un libellé ou une priorité. */
  private affected(ruleId: Id): Id[] {
    return (
      prep(
        this.ctx.db,
        `SELECT conversation_id AS id FROM conversation_labels WHERE rule_id = @r
         UNION SELECT m.conversation_id FROM message_labels ml JOIN messages m ON m.id = ml.message_id WHERE ml.rule_id = @r AND m.conversation_id IS NOT NULL
         UNION SELECT conversation_id FROM priority_origins WHERE rule_id = @r`,
      ).all({ r: ruleId }) as Array<{ id: Id }>
    ).map((r) => r.id);
  }

  async create(body: unknown): Promise<Rule> {
    const o = asObject(body);
    const name = reqString(o, 'name', 'nom', 200);
    const conditions = this.parseConditions(o.conditions);
    const wanted = this.parseTarget(o.target);
    const actions = this.parseActions(o.actions);
    const enabled = optBool(o, 'enabled', 'active') ?? true;
    const applyNow = optBool(o, 'applyToExisting') ?? false;
    const id = newId();
    const existing = wanted.kind === 'conversation' && wanted.conversationId ? [wanted.conversationId] : [];
    const { db, journal } = this.ctx;
    journal.mutate(existing, (touched) => {
      const target = this.adopt(wanted, name, touched);
      const { n } = prep(db, 'SELECT COALESCE(MAX(position), -1) + 1 AS n FROM rules').get() as { n: number };
      prep(db, 'INSERT INTO rules (id, name, enabled, conditions_json, target_json, actions_json, position, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
        id, name, +enabled, JSON.stringify(conditions), JSON.stringify(target), JSON.stringify(actions), n, toIso(this.ctx.now()),
      );
    });
    this.invalidate();
    this.refreshTargets(wanted);
    if (applyNow) await this.apply(id);
    return this.get(id);
  }

  async update(id: Id, body: unknown): Promise<Rule> {
    const rule = this.find(id);
    const o = asObject(body);
    const name = o.name === undefined ? rule.name : reqString(o, 'name', 'nom', 200);
    const conditions = o.conditions === undefined ? rule.conditions : this.parseConditions(o.conditions);
    const wanted = o.target === undefined ? rule.target : this.parseTarget(o.target);
    const actions = o.actions === undefined ? rule.actions : this.parseActions(o.actions);
    const enabled = optBool(o, 'enabled', 'active') ?? rule.enabled;
    const applyNow = optBool(o, 'applyToExisting') ?? false;
    const newConditions = JSON.stringify(conditions) !== JSON.stringify(rule.conditions);
    const newTarget = JSON.stringify(wanted) !== JSON.stringify(rule.target);
    const { db, journal } = this.ctx;

    journal.mutate(this.affected(id), (touched, watch) => {
      if (newTarget && wanted.kind === 'conversation' && wanted.conversationId) watch([wanted.conversationId]);
      const target = newTarget ? this.adopt(wanted, name, touched) : rule.target;
      prep(db, 'UPDATE rules SET name = ?, enabled = ?, conditions_json = ?, target_json = ?, actions_json = ? WHERE id = ?').run(
        name, +enabled, JSON.stringify(conditions), JSON.stringify(target), JSON.stringify(actions), id,
      );
      this.invalidate();
      if (enabled) {
        prep(db, 'DELETE FROM rule_errors WHERE rule_id = ?').run(id);
        this.slow.delete(id);
      }
      const next = this.find(id);
      const kept = newConditions || newTarget ? this.recheckMatches(next, newConditions) : [];
      if (newTarget && target.kind === 'label') {
        for (const row of kept) {
          if (!row.conversation_id) continue;
          watch([row.conversation_id]);
          this.applyOne({ ...next, actions: {} }, row, 'late', touched, watch);
        }
      }
      for (const c of withdrawRule(db, id)) touched.updated.add(c);
      if (newTarget) this.release(rule.target, touched, watch);
    });
    this.refreshTargets(rule.target, wanted);
    if (applyNow) await this.apply(id);
    return this.get(id);
  }

  /** Messages déjà retenus : oublie ceux qui ne correspondent plus ; renvoie les autres. */
  private recheckMatches(rule: LiveRule, conditionsChanged: boolean): Subject[] {
    const { db } = this.ctx;
    const rows = prep(
      db,
      `SELECT ${columns(true)} FROM rule_matches rm JOIN messages m ON m.id = rm.message_id JOIN folders f ON f.id = m.folder_id WHERE rm.rule_id = ?`,
    ).all(rule.id) as Subject[];
    if (!conditionsChanged) return rows;
    prep(db, 'DELETE FROM rule_pending WHERE rule_id = ?').run(rule.id);
    const forget = prep(db, 'DELETE FROM rule_matches WHERE rule_id = ? AND message_id = ?');
    return rows.filter((row) => {
      if (this.test(rule, factsOf(row))) return true;
      forget.run(rule.id, row.id);
      return false;
    });
  }

  /** Change l'ordre d'application, pour le courrier à venir : ce qui est déjà rangé ne bouge pas. */
  reorder(body: unknown): void {
    const ids = asObject(body).ids;
    if (!Array.isArray(ids) || ids.some((x) => typeof x !== 'string')) throw invalid('Champ « ids » invalide.');
    const { db } = this.ctx;
    const current = this.list().map((r) => r.id);
    const wanted = [...new Set(ids as Id[])].filter((id) => current.includes(id));
    const set = prep(db, 'UPDATE rules SET position = ? WHERE id = ?');
    db.transaction(() => [...wanted, ...current.filter((id) => !wanted.includes(id))].forEach((id, i) => set.run(i, id)))();
    this.invalidate();
  }

  remove(id: Id): void {
    const rule = this.find(id);
    this.ctx.journal.mutate([], (touched, watch) => this.detach(id, touched, watch));
    this.invalidate();
    this.refreshTargets(rule.target);
  }

  /** Supprime une règle et ce qu'elle seule avait posé, dans la transaction en cours. */
  detach(id: Id, touched: Touched, watch: Watch): void {
    const { db } = this.ctx;
    const row = prep(db, 'SELECT target_json FROM rules WHERE id = ?').get(id) as { target_json: string } | undefined;
    if (!row) return;
    watch(this.affected(id));
    prep(db, 'DELETE FROM rules WHERE id = ?').run(id);
    for (const c of withdrawRule(db, id)) touched.updated.add(c);
    this.release(parseJson<RuleTarget>(row.target_json, { kind: 'conversation', conversationId: null }), touched, watch);
  }

  /** Conversations absorbées par une fusion : leurs règles suivent. */
  retarget(from: Id[], to: Id): void {
    const { db } = this.ctx;
    const gone = new Set(from);
    for (const rule of this.live()) {
      if (rule.target.kind !== 'conversation' || !rule.target.conversationId || !gone.has(rule.target.conversationId)) continue;
      prep(db, 'UPDATE rules SET target_json = ? WHERE id = ?').run(JSON.stringify({ kind: 'conversation', conversationId: to }), rule.id);
    }
    this.invalidate();
  }

  /** Le nombre de règles d'un libellé fait partie de ce qu'on affiche. */
  private refreshTargets(...targets: RuleTarget[]): void {
    this.ctx.labels.scheduleRefresh(targets.flatMap((t) => (t.kind === 'label' ? [t.labelId] : [])));
  }

  // ───────────── Aperçu, application, suggestion ─────────────

  private candidateIds(): Id[] {
    return (
      prep(
        this.ctx.db,
        "SELECT m.id FROM messages m JOIN folders f ON f.id = m.folder_id WHERE f.role NOT IN ('drafts', 'trash', 'spam') ORDER BY m.date DESC, m.id",
      ).all() as Array<{ id: Id }>
    ).map((r) => r.id);
  }

  private loadMany(ids: Id[], body: boolean): Subject[] {
    return prep(
      this.ctx.db,
      `SELECT ${columns(body)} FROM messages m JOIN folders f ON f.id = m.folder_id WHERE m.id IN (SELECT value FROM json_each(?)) ORDER BY m.date DESC, m.id`,
    ).all(JSON.stringify(ids)) as Subject[];
  }

  async preview(body: unknown): Promise<RulePreview> {
    const conditions = this.parseConditions(asObject(body).conditions);
    const seen = new Set<string>();
    const sample: Id[] = [];
    try {
      for (const ids of chunk(this.candidateIds(), APPLY_CHUNK)) {
        for (const row of this.loadMany(ids, usesBody(conditions))) {
          const key = row.message_id ?? row.id;
          if (seen.has(key) || !safeMatch(conditions, factsOf(row))) continue;
          seen.add(key);
          if (sample.length < SAMPLE_SIZE) sample.push(row.id);
        }
        await pause();
      }
    } catch (err) {
      if (err instanceof RuleTooSlow) throw invalid(err.message);
      throw err;
    }
    return { matchCount: seen.size, sample: sample.map((id) => this.ctx.messages.summary(id)).filter((m) => m !== null) };
  }

  /** Rejoue la règle sur tout le courrier présent, par lots, sans bloquer le serveur. Un courrier en plusieurs copies compte une fois. */
  async apply(id: Id): Promise<{ matched: number }> {
    this.find(id);
    const matched = new Set<string>();
    for (const ids of chunk(this.candidateIds(), APPLY_CHUNK)) {
      // Relue à chaque lot : elle a pu être modifiée ou supprimée entre-temps.
      const rule = this.live().find((r) => r.id === id);
      if (!rule || (this.slow.get(id) ?? 0) >= MAX_SLOW || this.abort.signal.aborted) break;
      this.ctx.journal.mutate([], (touched, watch) => {
        const hits: Subject[] = [];
        for (const row of this.loadMany(ids, rule.usesBody)) {
          const facts = factsOf(row);
          if (this.test(rule, facts)) hits.push(row);
          else if (this.awaitsBody(rule, row, facts)) prep(this.ctx.db, 'INSERT OR IGNORE INTO rule_pending VALUES (?, ?)').run(row.id, rule.id);
        }
        if (hits.length === 0) return;
        watch(hits.map((r) => r.conversation_id ?? ''));
        for (const row of hits) {
          matched.add(row.message_id ?? row.id);
          // Un lot précédent, ou un message de ce lot, a pu dissoudre sa conversation.
          row.conversation_id = (prep(this.ctx.db, 'SELECT conversation_id AS id FROM messages WHERE id = ?').get(row.id) as { id: Id | null }).id;
          this.applyOne(rule, row, 'explicit', touched, watch);
        }
      });
      await pause();
    }
    this.flushActions();
    return { matched: matched.size };
  }

  suggest(body: unknown): RuleInput {
    const messageId = reqString(asObject(body), 'messageId', 'message');
    const row = this.load(messageId);
    if (!row || row.role === 'drafts') throw notFound('Message');
    const suggestion = suggestRuleFromMessage(factsOf(row), [...this.ctx.accounts.selfAddresses()]);
    // Cible proposée : le libellé principal de la conversation, sinon la conversation elle-même.
    const summary = row.conversation_id ? this.ctx.conversations.summary(row.conversation_id) : null;
    const labelId = summary?.labelIds[0];
    return {
      name: suggestion.name.slice(0, 200),
      enabled: true,
      conditions: suggestion.conditions,
      target: labelId
        ? { kind: 'label', labelId, scope: 'conversation' }
        : { kind: 'conversation', conversationId: row.conversation_id, ...(row.conversation_id ? {} : { title: stripSubjectPrefixes(row.subject) }) },
      actions: {},
      applyToExisting: true,
    };
  }
}
