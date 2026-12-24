import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SETTINGS,
  addressMatches,
  bumpViewScore,
  compareConversations,
  computeHeat,
  computeLabelHeat,
  DAY_MS,
  effectivePriority,
  heatColor,
  HOUR_MS,
  inQuietHours,
  isSubjectVariant,
  matchRule,
  mergeSettings,
  normalizeSubject,
  resolveConversationColor,
  resolveNotification,
  stripSubjectPrefixes,
  subjectSimilarity,
  suggestRuleFromMessage,
  validateRuleConditions,
  type RuleFacts,
} from '../src/index';

describe('sujets', () => {
  it('retire les préfixes et balises, y compris à la française', () => {
    expect(stripSubjectPrefixes('RE : TR: [EXTERNE] Devis toiture')).toBe('Devis toiture');
    expect(stripSubjectPrefixes('Re[2]: Fwd: Réunion')).toBe('Réunion');
    expect(stripSubjectPrefixes('RE\u00a0: Réf : Point chantier')).toBe('Point chantier');
    expect(stripSubjectPrefixes('[Liste]')).toBe('[Liste]');
    expect(stripSubjectPrefixes('Réunion : ordre du jour')).toBe('Réunion : ordre du jour');
  });

  it('normalise casse, accents et ponctuation', () => {
    expect(normalizeSubject('TR: Réunion — Été 2026 !')).toBe('reunion ete 2026');
  });

  it('reconnaît les variantes et rejette les sujets sans rapport', () => {
    expect(subjectSimilarity('Devis toiture', 'RE: devis TOITURE')).toBe(1);
    expect(isSubjectVariant('Facture n° 2026-118', 'Facture n° 2026-119')).toBe(true);
    expect(isSubjectVariant('Projet Alpha – compte rendu de réunion', 'Projet Alpha')).toBe(true);
    expect(isSubjectVariant('Devis toiture bâtiment B – relance', 'Devis toiture bâtiment B')).toBe(true);
    expect(isSubjectVariant('Vos vacances à prix réduit', 'Devis toiture bâtiment B')).toBe(false);
    expect(isSubjectVariant('', 'Devis')).toBe(false);
  });
});

const facts = (over: Partial<RuleFacts> = {}): RuleFacts => ({
  accountId: 'a1',
  from: { address: 'Marie.Durand@Cabinet-Durand.fr', name: 'Marie Durand' },
  to: [{ address: 'moi@exemple.fr' }],
  cc: [{ address: 'compta@sous.cabinet-durand.fr' }],
  subject: 'RE: Devis toiture bâtiment B',
  text: 'Veuillez trouver le devis en pièce jointe.',
  hasAttachments: true,
  ...over,
});

describe('règles', () => {
  it('compare adresses, domaines et jokers', () => {
    expect(addressMatches('marie.durand@cabinet-durand.fr', 'Marie.Durand@Cabinet-Durand.fr')).toBe(true);
    expect(addressMatches('@cabinet-durand.fr', 'x@sous.cabinet-durand.fr')).toBe(true);
    expect(addressMatches('*@cabinet-durand.fr', 'x@autre-cabinet-durand.fr')).toBe(false);
    expect(addressMatches('compta*@*.fr', 'compta@sous.cabinet-durand.fr')).toBe(true);
    expect(addressMatches('', 'x@y.fr')).toBe(false);
  });

  it('évalue participants, sujet, corps, compte et pièce jointe', () => {
    expect(
      matchRule(
        {
          match: 'all',
          participants: { values: ['@cabinet-durand.fr'], fields: ['from'], mode: 'any' },
          subject: { mode: 'variant', value: 'Devis toiture bâtiment B' },
        },
        facts(),
      ),
    ).toBe(true);
    expect(
      matchRule(
        { match: 'all', participants: { values: ['a@b.fr', '@cabinet-durand.fr'], fields: ['from', 'cc'], mode: 'all' } },
        facts(),
      ),
    ).toBe(false);
    expect(
      matchRule({ match: 'any', subject: { mode: 'contains', value: 'FACTURE' }, body: { contains: 'pièce jointe' } }, facts()),
    ).toBe(true);
    expect(matchRule({ match: 'all', accountIds: ['a2'] }, facts())).toBe(false);
    expect(matchRule({ match: 'all', hasAttachment: true }, facts())).toBe(true);
    expect(matchRule({ match: 'all', subject: { mode: 'regex', value: 'devis\\s+toi' } }, facts())).toBe(true);
    expect(matchRule({ match: 'all', subject: { mode: 'regex', value: '(' } }, facts())).toBe(false);
    expect(matchRule({ match: 'all' }, facts())).toBe(false);
  });

  it('valide et suggère', () => {
    expect(validateRuleConditions({ match: 'all' })).toHaveLength(1);
    expect(validateRuleConditions({ match: 'all', subject: { mode: 'regex', value: '(' } })).toHaveLength(1);
    const s = suggestRuleFromMessage(facts(), ['moi@exemple.fr']);
    expect(s.name).toBe('Devis toiture bâtiment B');
    expect(s.conditions.participants?.values).toEqual(['marie.durand@cabinet-durand.fr', 'compta@sous.cabinet-durand.fr']);
    expect(s.conditions.subject?.mode).toBe('variant');
    expect(matchRule(s.conditions, facts({ subject: 'TR: devis toiture batiment b (v2)' }))).toBe(true);
  });
});

describe('chaleur', () => {
  const s = DEFAULT_SETTINGS.heat;
  const now = Date.UTC(2026, 11, 24, 17, 0, 0);

  it('refroidit avec le temps et réchauffe avec les consultations', () => {
    const fresh = computeHeat({ lastIncomingAt: now, unreadCount: 1, viewScore: 0, viewScoreAt: null, priority: 2 }, s, now);
    const old = computeHeat({ lastIncomingAt: now - 10 * DAY_MS, unreadCount: 1, viewScore: 0, viewScoreAt: null, priority: 2 }, s, now);
    expect(fresh).toBeGreaterThan(old);
    let v = { score: 0, at: null as number | null };
    for (let i = 0; i < 6; i++) v = bumpViewScore(v, now - (6 - i) * HOUR_MS, s.viewsHalfLifeDays * DAY_MS);
    const consulted = computeHeat({ lastIncomingAt: now - 10 * DAY_MS, unreadCount: 0, viewScore: v.score, viewScoreAt: v.at, priority: 2 }, s, now);
    const ignored = computeHeat({ lastIncomingAt: now - 10 * DAY_MS, unreadCount: 0, viewScore: 0, viewScoreAt: null, priority: 2 }, s, now);
    expect(consulted).toBeGreaterThan(ignored + 10);
    expect(fresh).toBeLessThanOrEqual(100);
    expect(old).toBeGreaterThanOrEqual(0);
  });

  it('respecte la priorité et le mode muet', () => {
    const base = { lastIncomingAt: now - HOUR_MS, unreadCount: 2, viewScore: 0, viewScoreAt: null };
    const urgent = computeHeat({ ...base, priority: 4 }, s, now);
    const normal = computeHeat({ ...base, priority: 2 }, s, now);
    const muted = computeHeat({ ...base, priority: 0 }, s, now);
    expect(urgent).toBeGreaterThan(normal);
    expect(muted).toBeLessThan(normal / 2);
    expect(effectivePriority(null, [1, 3])).toBe(3);
    expect(effectivePriority(1, [4])).toBe(1);
    expect(effectivePriority(undefined, [])).toBe(2);
  });

  it('calcule la chaleur des libellés et les couleurs', () => {
    expect(computeLabelHeat([90, 80, 10, 70], { score: 0, at: null }, s, now)).toBe(64);
    expect(computeLabelHeat([], { score: 0, at: null }, s, now)).toBe(0);
    expect(heatColor(0, s)).toBe(s.coldColor);
    expect(heatColor(50, s)).toBe(s.warmColor);
    expect(heatColor(100, s)).toBe(s.hotColor);
    const labels = [
      { effectiveColor: '#111111', priority: 2 as const, position: 0 },
      { effectiveColor: '#222222', priority: 4 as const, position: 5 },
    ];
    const common = { heat: 100, labels, accountColor: '#333333', heatSettings: s };
    expect(resolveConversationColor({ ...common, colorMode: 'inherit', color: null })).toBe('#222222');
    expect(resolveConversationColor({ ...common, colorMode: 'inherit', color: null, labels: [] })).toBe('#333333');
    expect(resolveConversationColor({ ...common, colorMode: 'manual', color: '#abcdef' })).toBe('#abcdef');
    expect(resolveConversationColor({ ...common, colorMode: 'auto', color: null })).toBe(s.hotColor);
  });

  it('trie : épinglées, puis chaleur, priorité ou date', () => {
    const c = (id: string, heat: number, p: 0 | 1 | 2 | 3 | 4, date: string, pinned = false) => ({
      id,
      heat,
      effectivePriority: p,
      lastMessageAt: date,
      pinned,
    });
    const list = [c('a', 10, 4, '2026-12-01'), c('b', 90, 1, '2026-12-02'), c('c', 50, 2, '2026-12-03'), c('d', 1, 0, '2026-11-01', true)];
    const ids = (sort: 'heat' | 'date' | 'priority') => [...list].sort((x, y) => compareConversations(x, y, sort)).map((x) => x.id).join('');
    expect(ids('heat')).toBe('dbca');
    expect(ids('priority')).toBe('dacb');
    expect(ids('date')).toBe('dcba');
  });
});

describe('notifications et réglages', () => {
  const n = DEFAULT_SETTINGS.notifications;
  it('gère les heures de silence, y compris à cheval sur minuit', () => {
    expect(inQuietHours(n.quietHours, 23 * 60)).toBe(true);
    expect(inQuietHours(n.quietHours, 6 * 60 + 59)).toBe(true);
    expect(inQuietHours(n.quietHours, 12 * 60)).toBe(false);
    expect(inQuietHours({ enabled: false, start: '22:00', end: '07:00' }, 23 * 60)).toBe(false);
  });

  it('décide selon priorité, surcharges de libellé, silence et sourdine', () => {
    const base = { labelOverrides: [], muted: false, settings: n };
    expect(resolveNotification({ ...base, priority: 1, localMinutes: 600 }).notify).toBe(false);
    expect(resolveNotification({ ...base, priority: 3, localMinutes: 600 })).toMatchObject({ notify: true, policy: { sound: true } });
    expect(resolveNotification({ ...base, priority: 3, localMinutes: 23 * 60 })).toMatchObject({ notify: false, reason: 'quiet-hours' });
    expect(resolveNotification({ ...base, priority: 4, localMinutes: 23 * 60 }).notify).toBe(true);
    expect(resolveNotification({ ...base, priority: 4, muted: true, localMinutes: 600 })).toMatchObject({ notify: false, reason: 'muted' });
    expect(
      resolveNotification({
        ...base,
        priority: 1,
        labelOverrides: [{ priority: 1, notify: { enabled: true, sound: true } }],
        localMinutes: 600,
      }),
    ).toMatchObject({ notify: true, policy: { sound: true } });
  });

  it('fusionne les réglages partiels sans perdre le reste', () => {
    const merged = mergeSettings(DEFAULT_SETTINGS, { display: { density: 'compact' }, heat: { viewsWeight: 0.9 } });
    expect(merged.display.density).toBe('compact');
    expect(merged.display.previewLines).toBe(1);
    expect(merged.heat.viewsWeight).toBe(0.9);
    expect(merged.notifications.byPriority).toHaveLength(5);
    expect(DEFAULT_SETTINGS.display.density).toBe('normal');
  });
});
