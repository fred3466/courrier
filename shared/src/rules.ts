/**
 * Évaluation des règles (libellés et conversations auto-alimentés).
 * Logique pure : le serveur l'applique au courrier, l'interface s'en sert pour les aperçus.
 */
import type { Address, ParticipantCondition, RuleConditions, RuleFacts, RuleInput, SubjectCondition } from './types';
import { DEFAULT_VARIANT_THRESHOLD, foldText, normalizeSubject, stripSubjectPrefixes, subjectSimilarity } from './subject';

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Compare une adresse à un motif :
 *  - « @exemple.fr » ou « *@exemple.fr » : tout le domaine (sous-domaines compris) ;
 *  - motif avec « * » : joker ;
 *  - sinon égalité stricte, sans tenir compte de la casse.
 */
export function addressMatches(pattern: string, address: string): boolean {
  const p = pattern.trim().toLowerCase();
  const a = address.trim().toLowerCase();
  if (!p || !a) return false;
  if (p.startsWith('@') || p.startsWith('*@')) {
    const domain = p.slice(p.indexOf('@') + 1);
    const at = a.lastIndexOf('@');
    if (at < 0 || !domain) return false;
    const d = a.slice(at + 1);
    return d === domain || d.endsWith(`.${domain}`);
  }
  if (p.includes('*')) {
    const re = new RegExp(`^${p.split('*').map(escapeRegExp).join('.*')}$`);
    return re.test(a);
  }
  return p === a;
}

function addressesOf(facts: RuleFacts, cond: ParticipantCondition): Address[] {
  const out: Address[] = [];
  const fields = cond.fields.length ? cond.fields : (['from', 'to', 'cc'] as const);
  for (const f of fields) {
    if (f === 'from') out.push(facts.from);
    else if (f === 'to') out.push(...facts.to);
    else out.push(...facts.cc);
  }
  return out;
}

export function matchParticipants(cond: ParticipantCondition, facts: RuleFacts): boolean {
  const values = cond.values.map((v) => v.trim()).filter(Boolean);
  if (values.length === 0) return false;
  const addrs = addressesOf(facts, cond).map((a) => a.address);
  const found = (pattern: string) => addrs.some((a) => addressMatches(pattern, a));
  return cond.mode === 'all' ? values.every(found) : values.some(found);
}

export function matchSubject(cond: SubjectCondition, subject: string): boolean {
  const value = cond.value ?? '';
  if (value.trim() === '') return false;
  switch (cond.mode) {
    case 'contains':
      return foldText(subject).includes(foldText(value));
    case 'equals':
      return normalizeSubject(subject) === normalizeSubject(value);
    case 'variant':
      return subjectSimilarity(subject, value) >= (cond.threshold ?? DEFAULT_VARIANT_THRESHOLD);
    case 'regex':
      try {
        return new RegExp(value, 'i').test(subject);
      } catch {
        return false;
      }
  }
}

/** Vrai si le message satisfait la règle. Une règle sans aucune condition ne correspond à rien. */
export function matchRule(conditions: RuleConditions, facts: RuleFacts): boolean {
  const results: boolean[] = [];
  if (conditions.participants) results.push(matchParticipants(conditions.participants, facts));
  if (conditions.subject) results.push(matchSubject(conditions.subject, facts.subject));
  if (conditions.body && conditions.body.contains.trim() !== '') {
    results.push(foldText(facts.text ?? '').includes(foldText(conditions.body.contains)));
  }
  if (conditions.accountIds && conditions.accountIds.length > 0) {
    results.push(conditions.accountIds.includes(facts.accountId));
  }
  if (typeof conditions.hasAttachment === 'boolean') {
    results.push(facts.hasAttachments === conditions.hasAttachment);
  }
  if (results.length === 0) return false;
  return conditions.match === 'any' ? results.some(Boolean) : results.every(Boolean);
}

/** Erreurs de saisie d'une règle, en français ; tableau vide si elle est valide. */
export function validateRuleConditions(conditions: RuleConditions): string[] {
  const errors: string[] = [];
  const hasParticipants = !!conditions.participants && conditions.participants.values.some((v) => v.trim() !== '');
  const hasSubject = !!conditions.subject && conditions.subject.value.trim() !== '';
  const hasBody = !!conditions.body && conditions.body.contains.trim() !== '';
  const hasAccounts = !!conditions.accountIds && conditions.accountIds.length > 0;
  const hasAttachment = typeof conditions.hasAttachment === 'boolean';
  if (!hasParticipants && !hasSubject && !hasBody && !hasAccounts && !hasAttachment) {
    errors.push('Ajoutez au moins une condition.');
  }
  if (conditions.subject?.mode === 'regex' && hasSubject) {
    try {
      new RegExp(conditions.subject.value);
    } catch {
      errors.push('Expression régulière invalide.');
    }
  }
  if (conditions.subject?.threshold !== undefined) {
    const t = conditions.subject.threshold;
    if (!(t > 0 && t <= 1)) errors.push('Le seuil de ressemblance doit être compris entre 0 et 1.');
  }
  return errors;
}

/**
 * Propose une règle à partir d'un message : ses interlocuteurs (hors utilisateur)
 * et les variantes de son sujet. Point de départ de « Créer une règle depuis ce message ».
 */
export function suggestRuleFromMessage(
  facts: RuleFacts,
  selfAddresses: string[],
): Pick<RuleInput, 'name' | 'conditions'> {
  const self = new Set(selfAddresses.map((a) => a.toLowerCase()));
  const others: string[] = [];
  for (const a of [facts.from, ...facts.to, ...facts.cc]) {
    const addr = a.address.toLowerCase();
    if (addr && !self.has(addr) && !others.includes(addr)) others.push(addr);
  }
  const cleanSubject = stripSubjectPrefixes(facts.subject);
  const conditions: RuleConditions = { match: 'all' };
  if (others.length > 0) {
    conditions.participants = { values: others.slice(0, 5), fields: ['from', 'to', 'cc'], mode: 'any' };
  }
  if (cleanSubject) {
    conditions.subject = { mode: 'variant', value: cleanSubject, threshold: DEFAULT_VARIANT_THRESHOLD };
  }
  return { name: cleanSubject || others[0] || 'Nouvelle règle', conditions };
}
