import { expect, it } from 'vitest';
import type { ConversationDetail, ConversationSummary, Label, Page, Rule } from '@courrier/shared';
import { startDemo } from '../src/demo/index';
import { TestServer, until } from './helpers';

it('la démonstration arrive déjà organisée, et se relance sans doublon', async () => {
  const s = await TestServer.start();
  try {
    for (let launch = 0; launch < 2; launch++) {
      const stop = await startDemo(s.app.ctx);
      const site = await until('gestes de démonstration', async () =>
        (await s.ok<Page<ConversationSummary>>('GET', '/conversations?view=all&limit=100')).items.find((c) => c.title.includes('Refonte') && c.pinned),
      );
      expect((await s.ok<ConversationDetail>('GET', `/conversations/${site.id}`)).links).toHaveLength(1);
      const labels = await s.ok<Label[]>('GET', '/labels');
      expect(labels.map((l) => [l.name, l.conversationCount])).toEqual([['Copropriété', 1], ['Clients', 1], ['Famille', 1], ['Factures et banque', 3], ['À faire', 2]]);
      const inbox = async (): Promise<ConversationSummary[]> => (await s.ok<Page<ConversationSummary>>('GET', '/conversations?view=inbox&sort=priority')).items;
      // Règle sur le corps : elle joue dès que les extraits arrivent, juste après la synchro.
      await until('devis urgent', async () => (await inbox()).find((c) => c.title.includes('toiture'))?.effectivePriority === 4);
      expect((await inbox()).find((c) => c.title === 'Infolettres')).toMatchObject({ messageCount: 1, priority: 1 });
      expect(await s.ok<Rule[]>('GET', '/rules')).toHaveLength(7);
      await stop();
    }
  } finally {
    await s.stop();
  }
});
