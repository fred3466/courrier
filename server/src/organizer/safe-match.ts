/**
 * `matchRule()` borné dans le temps. Une expression régulière saisie par l'utilisateur (ou un motif à plusieurs « * »)
 * peut demander un temps exponentiel : elle s'exécute sous la garde de `vm`, que V8 sait interrompre.
 */
import vm from 'node:vm';
import { matchRule, type RuleConditions, type RuleFacts } from '@courrier/shared';

const LIMIT_MS = 100;
const MAX_SUBJECT = 1000;

export class RuleTooSlow extends Error {
  constructor() {
    super('Expression trop lente : simplifiez-la (évitez les répétitions imbriquées, comme « (a+)+ »).');
  }
}

const sandbox: { run: () => boolean } = { run: () => false };
const context = vm.createContext(sandbox);
const script = new vm.Script('run()');

function bounded(run: () => boolean): boolean {
  sandbox.run = run;
  try {
    return script.runInContext(context, { timeout: LIMIT_MS }) as boolean;
  } catch (err) {
    if ((err as { code?: string }).code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') throw new RuleTooSlow();
    throw err;
  } finally {
    sandbox.run = () => false;
  }
}

function isRisky(c: RuleConditions): boolean {
  return c.subject?.mode === 'regex' || !!c.participants?.values.some((v) => v.split('*').length > 2);
}

/** Même résultat que `matchRule` ; lève `RuleTooSlow` au-delà du délai. */
export function safeMatch(conditions: RuleConditions, facts: RuleFacts): boolean {
  if (!isRisky(conditions)) return matchRule(conditions, facts);
  const short = facts.subject.length > MAX_SUBJECT ? { ...facts, subject: facts.subject.slice(0, MAX_SUBJECT) } : facts;
  return bounded(() => matchRule(conditions, short));
}

/** Essaie une expression sur des textes connus pour faire exploser les expressions fragiles ; lève `RuleTooSlow`. */
export function probeRegex(source: string, samples: string[]): void {
  const re = new RegExp(source, 'i');
  const hard = ['a', '1', ' ', 'a ', 'a1', 'ab', '-', '.', 'é'].map((s) => `${s.repeat(60)}!\n`);
  const literal = source.replace(/[^\p{L}\p{N}]+/gu, '').slice(0, 5);
  if (literal) hard.push(`${literal.repeat(40)}!\n`);
  for (const text of hard) bounded(() => re.test(text));
  if (samples.length) bounded(() => samples.some((t) => re.test(t.slice(0, MAX_SUBJECT))) || true);
}
