/** Une règle, dite en une phrase. Sert à la liste des règles et à l'éditeur. */
import { DEFAULT_VARIANT_THRESHOLD, PRIORITY_NAMES } from '@courrier/shared';
import type { Account, Id, Label, ParticipantField, RuleActions, RuleConditions, RuleTarget } from '@courrier/shared';

export interface SentencePart {
  text: string;
  /** Valeur choisie par l'utilisateur : mise en avant. */
  strong?: boolean;
  /** Couleur du libellé cité. */
  color?: string;
}

export interface SentenceContext {
  labels: Label[];
  accounts: Account[];
  /** Titres des conversations visées, s'ils sont connus. */
  conversationTitles: Record<Id, string>;
}

const FIELD_VERBS: Record<string, string> = {
  from: 'vient de',
  to: 'est adressé à',
  cc: 'met en copie',
  'from,to': 'vient de ou est adressé à',
  'cc,from': 'vient de ou met en copie',
  'cc,to': 'est adressé ou en copie à',
  'cc,from,to': 'implique',
};

export function fieldsVerb(fields: ParticipantField[]): string {
  const key = [...new Set(fields.length > 0 ? fields : (['from', 'to', 'cc'] as const))].sort().join(',');
  return FIELD_VERBS[key] ?? 'implique';
}

/** « @exemple.fr » se lit « tout exemple.fr ». */
export function participantText(value: string): string {
  const v = value.trim();
  return v.startsWith('@') || v.startsWith('*@') ? `tout ${v.slice(v.indexOf('@') + 1)}` : v;
}

function joined(items: string[], word: string): SentencePart[] {
  const shown = items.length > 3 ? [...items.slice(0, 2), `${items.length - 2} autres`] : items;
  return shown.flatMap((text, i) => (i === 0 ? [{ text, strong: true }] : [{ text: i === shown.length - 1 ? ` ${word} ` : ', ' }, { text, strong: true }]));
}

export function conditionParts(c: RuleConditions, ctx: SentenceContext): SentencePart[][] {
  const out: SentencePart[][] = [];
  const people = c.participants?.values.map(participantText).filter(Boolean) ?? [];
  if (c.participants && people.length > 0) out.push([{ text: `${fieldsVerb(c.participants.fields)} ` }, ...joined(people, c.participants.mode === 'all' ? 'et' : 'ou')]);
  if (c.subject?.value.trim()) {
    const verb = { contains: 'a un sujet qui contient', equals: 'a pour sujet exact', variant: 'a un sujet proche de', regex: 'a un sujet qui suit le motif' }[c.subject.mode];
    out.push([{ text: `${verb} ` }, { text: c.subject.mode === 'regex' ? `/${c.subject.value}/` : `« ${c.subject.value.trim()} »`, strong: true }]);
  }
  if (c.body?.contains.trim()) out.push([{ text: 'contient ' }, { text: `« ${c.body.contains.trim()} »`, strong: true }]);
  if (c.accountIds?.length) out.push([{ text: 'arrive sur ' }, ...joined(c.accountIds.map((id) => ctx.accounts.find((a) => a.id === id)?.label ?? 'un compte supprimé'), 'ou')]);
  if (typeof c.hasAttachment === 'boolean') out.push([{ text: c.hasAttachment ? 'a une pièce jointe' : "n'a pas de pièce jointe", strong: true }]);
  return out;
}

export function targetParts(target: RuleTarget, actions: RuleActions, ctx: SentenceContext): SentencePart[] {
  const out: SentencePart[] = [];
  if (target.kind === 'label') {
    const label = ctx.labels.find((l) => l.id === target.labelId);
    out.push(
      { text: target.scope === 'message' ? 'ajouter ce seul message à ' : 'ajouter sa conversation à ' },
      label ? { text: label.name, strong: true, color: label.effectiveColor } : { text: 'un libellé à choisir', strong: true },
    );
  } else {
    const title = target.conversationId ? (ctx.conversationTitles[target.conversationId] ?? 'une conversation') : target.title?.trim();
    out.push({ text: 'le ranger dans la conversation ' }, { text: title ? `« ${title} »` : 'à nommer', strong: true });
  }
  if (actions.setPriority !== undefined) out.push({ text: ', priorité ' }, { text: PRIORITY_NAMES[actions.setPriority].toLowerCase(), strong: true });
  if (actions.markRead) out.push({ text: ', le marquer ' }, { text: 'lu', strong: true });
  if (actions.archive) out.push({ text: ", l'" }, { text: 'archiver', strong: true });
  return out;
}

export function ruleSentence(rule: { conditions: RuleConditions; target: RuleTarget; actions?: RuleActions }, ctx: SentenceContext): SentencePart[] {
  const conditions = conditionParts(rule.conditions, ctx);
  const word = rule.conditions.match === 'any' ? ' ou ' : ' et ';
  const when: SentencePart[] = conditions.length === 0 ? [{ text: '…' }] : conditions.flatMap((parts, i) => (i === 0 ? parts : [{ text: word }, ...parts]));
  return [{ text: 'Quand un message ' }, ...when, { text: ' : ' }, ...targetParts(rule.target, rule.actions ?? {}, ctx)];
}

export const sentenceText = (parts: SentencePart[]): string => parts.map((p) => p.text).join('');

/** Nom proposé quand l'utilisateur n'en donne pas. */
export function suggestRuleName(c: RuleConditions): string {
  const subject = c.subject?.value.trim();
  const people = c.participants?.values.filter((v) => v.trim()) ?? [];
  const first = people[0] ? participantText(people[0]).replace(/^tout /, '') : '';
  const who = first && people.length > 1 ? `${first} +${people.length - 1}` : first;
  return (subject && who ? `${subject}, ${who}` : subject || who || c.body?.contains.trim() || 'Nouvelle règle').slice(0, 80);
}

/** « x@exemple.fr » bascule vers « @exemple.fr ». Null si ce n'est pas une adresse complète. */
export function domainOf(value: string): string | null {
  const at = value.lastIndexOf('@');
  return at > 0 && !value.startsWith('*') && at < value.length - 1 ? value.slice(at) : null;
}

/** Accepte une adresse, un domaine (« exemple.fr », « @exemple.fr ») ou un joker (« factures*@exemple.fr »). */
export function parseParticipant(text: string): string | null {
  const v = (/<([^>]+)>/.exec(text)?.[1] ?? text).trim().toLowerCase().replace(/[,;]+$/, '');
  if (/^(\*?@)[^\s@]+\.[^\s@]+$/.test(v)) return v.slice(v.indexOf('@'));
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) return v;
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(v)) return `@${v}`;
  return null;
}

export const THRESHOLDS = { min: 0.5, max: 1, step: 0.05, initial: DEFAULT_VARIANT_THRESHOLD };

export function thresholdText(t: number): string {
  if (t >= 0.95) return 'Presque identique';
  if (t >= 0.8) return 'Très proche';
  if (t >= 0.65) return 'Proche';
  return 'Lointain : vérifiez bien la liste';
}
