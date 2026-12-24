/**
 * Normalisation des sujets et mesure de ressemblance (« variantes du sujet »).
 * Logique pure, partagée par le serveur (règles, fils) et l'interface (aperçus, démo).
 */

// Préfixes de réponse / transfert courants (fr, en, de, es, it, nl, nordiques), avec compteur optionnel : "Re[2]:", "RE (3) :".
const PREFIX_RE =
  /^(?:re|r[ée]p|r[ée]f|fw|fwd|tr|transf|aw|wg|sv|vs|antw|doorst|rv|res|enc|odp|pd)\s*(?:\[\d+\]|\(\d+\))?\s*[:：]\s*/i;
// Balise entre crochets en tête : "[EXTERNE]", "[liste-dev]".
const TAG_RE = /^\[[^\]]{1,40}\]\s*/;

/** Retire les préfixes (Re:, TR:, Fwd:…) et balises [..] en tête, autant de fois que nécessaire. */
export function stripSubjectPrefixes(subject: string): string {
  let s = (subject ?? '').trim();
  for (let i = 0; i < 20; i++) {
    const next = s.replace(PREFIX_RE, '').replace(TAG_RE, '').trim();
    if (next === s) break;
    // Ne jamais vider entièrement un sujet réduit à une balise.
    if (next === '') break;
    s = next;
  }
  return s;
}

/** Minuscules, sans accents, ponctuation réduite à des espaces. */
export function foldText(text: string): string {
  return (text ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** Forme canonique d'un sujet : sans préfixes ni balises, repliée. */
export function normalizeSubject(subject: string): string {
  return foldText(stripSubjectPrefixes(subject));
}

function bigrams(s: string): Map<string, number> {
  const map = new Map<string, number>();
  const t = s.replace(/\s+/g, ' ');
  for (let i = 0; i < t.length - 1; i++) {
    const g = t.slice(i, i + 2);
    map.set(g, (map.get(g) ?? 0) + 1);
  }
  return map;
}

function diceBigrams(a: string, b: string): number {
  if (a.length < 2 || b.length < 2) return a === b ? 1 : 0;
  const A = bigrams(a);
  const B = bigrams(b);
  let inter = 0;
  let total = 0;
  for (const [g, n] of A) {
    total += n;
    const m = B.get(g);
    if (m) inter += Math.min(n, m);
  }
  for (const n of B.values()) total += n;
  return total === 0 ? 0 : (2 * inter) / total;
}

function jaccardTokens(a: string, b: string): number {
  const A = new Set(a.split(' ').filter(Boolean));
  const B = new Set(b.split(' ').filter(Boolean));
  if (A.size === 0 || B.size === 0) return 0;
  let inter = 0;
  for (const t of A) if (B.has(t)) inter++;
  return inter / (A.size + B.size - inter);
}

/**
 * Ressemblance de deux sujets, de 0 à 1, après normalisation.
 * Prend le meilleur de trois mesures : mots communs, bigrammes de caractères,
 * et inclusion d'un sujet dans l'autre (« Projet Alpha » dans « Projet Alpha – compte rendu »).
 */
export function subjectSimilarity(a: string, b: string): number {
  const na = normalizeSubject(a);
  const nb = normalizeSubject(b);
  if (na === '' || nb === '') return 0;
  if (na === nb) return 1;
  let score = Math.max(jaccardTokens(na, nb), diceBigrams(na, nb));
  const [short, long] = na.length <= nb.length ? [na, nb] : [nb, na];
  if (short.length >= 8 && short.includes(' ') && ` ${long} `.includes(` ${short} `)) {
    score = Math.max(score, 0.9);
  }
  return Math.min(1, score);
}

export const DEFAULT_VARIANT_THRESHOLD = 0.75;

/** Vrai si `subject` est une variante de `reference` au seuil donné. */
export function isSubjectVariant(
  subject: string,
  reference: string,
  threshold: number = DEFAULT_VARIANT_THRESHOLD,
): boolean {
  return subjectSimilarity(subject, reference) >= threshold;
}
