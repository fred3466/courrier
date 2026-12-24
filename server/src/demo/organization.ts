/** Libellés, règles et priorités fictifs de la démonstration ; tout passe par les mêmes services que l'API. */
import type { ExternalLinkInput, LabelInput, RuleInput } from '@courrier/shared';
import type { AppContext } from '../context';
import { prep } from '../db/index';

type RuleSpec = Pick<RuleInput, 'name' | 'conditions' | 'actions'>;

const from = (...values: string[]): RuleInput['conditions'] => ({ match: 'all', participants: { values, fields: ['from', 'to', 'cc'], mode: 'any' } });

const LABELS: Array<{ label: LabelInput; rules: RuleSpec[] }> = [
  {
    label: { name: 'Copropriété', description: 'Syndic, travaux, assemblées', color: '#0891b2', priority: 3 },
    rules: [
      { name: 'Syndic et couvreur', conditions: from('@syndic-exemple.fr', '@couverture-exemple.fr') },
      { name: 'Tout ce qui parle de la toiture', conditions: { match: 'all', subject: { mode: 'variant', value: 'Réfection de la toiture – devis à valider' } } },
      { name: 'Signature demandée : urgent', conditions: { match: 'all', body: { contains: 'devis signé' } }, actions: { setPriority: 4 } },
    ],
  },
  { label: { name: 'Clients', color: '#ea580c', priority: 3 }, rules: [{ name: 'Clients de l’atelier', conditions: from('@client-exemple.com') }] },
  { label: { name: 'Famille', color: '#db2777', priority: 2, notify: { sound: true } }, rules: [{ name: 'Famille', conditions: from('@famille-exemple.fr') }] },
  {
    label: { name: 'Factures et banque', description: 'Couleur selon l’actualité', colorMode: 'auto', color: '#ca8a04', priority: 1 },
    rules: [{ name: 'Factures et relevés', conditions: { match: 'any', subject: { mode: 'regex', value: '^(facture|votre relevé)\\b' }, participants: { values: ['@banque-exemple.fr'], fields: ['from'], mode: 'any' } } }],
  },
  { label: { name: 'À faire', color: '#9333ea', priority: 2, pinned: true }, rules: [] },
];

/** Avant la première synchro : les règles classeront le courrier à son arrivée. Ne touche à rien si des libellés existent déjà. */
export async function seedRules(ctx: AppContext): Promise<void> {
  if (ctx.labels.rows().length > 0) return;
  for (const { label, rules } of LABELS) {
    const { id } = ctx.labels.create(label);
    for (const r of rules) await ctx.rules.create({ ...r, target: { kind: 'label', labelId: id, scope: 'conversation' } } satisfies RuleInput);
  }
  await ctx.rules.create({
    name: 'Infolettres, réunies en une conversation',
    conditions: from('lettre@*'),
    target: { kind: 'conversation', conversationId: null, title: 'Infolettres' },
    actions: { setPriority: 1 },
  } satisfies RuleInput);
}

/** Après la synchro : gestes que ferait l'utilisateur (ajouts à la main, consultations, lien vers un projet). */
export function seedGestures(ctx: AppContext): void {
  const conversation = (subject: string): string | undefined =>
    (prep(ctx.db, 'SELECT conversation_id AS id FROM messages WHERE subject LIKE ? AND conversation_id IS NOT NULL ORDER BY date DESC LIMIT 1').get(`%${subject}%`) as { id: string } | undefined)?.id;
  const [roof, site, photos, trip] = ['toiture', 'Refonte du site', 'Photos à imprimer', 'raquettes'].map(conversation);
  const todo = ctx.labels.rows().find((l) => l.name === 'À faire')?.id;
  if (todo) for (const id of [photos, roof]) if (id) ctx.labels.addToConversation(id, todo);
  for (const [id, views] of [[site, 5], [roof, 3], [trip, 1]] as const) for (let i = 0; id && i < views; i++) ctx.grouping.recordView(id);
  if (site) {
    ctx.conversations.update(site, { pinned: true });
    ctx.links.add(site, { app: 'projets', kind: 'projet', externalId: 'PRJ-12', title: 'Refonte du site', url: 'https://projets.exemple/PRJ-12' } satisfies ExternalLinkInput);
  }
}
