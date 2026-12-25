import { beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '@courrier/shared';
import type { ConversationSummary, ServerEvent } from '@courrier/shared';
import { DemoClient } from '../src/api/demo';

let client: DemoClient;
let now: number;
beforeEach(() => {
  now = new Date(2026, 11, 24, 15, 0).getTime();
  client = new DemoClient({ now: () => now });
});

const inbox = async (sort: 'heat' | 'priority' | 'date' = 'heat') => (await client.listConversations({ view: 'inbox', sort, limit: 200 })).items;
const plain = async (min = 1): Promise<ConversationSummary> => {
  const found = (await inbox()).find((c) => !c.pinned && c.messageCount >= min);
  if (!found) throw new Error('jeu de démonstration trop pauvre');
  return found;
};

describe('réception unifiée', () => {
  it('réunit tous les comptes et respecte chaque tri, épinglées en tête', async () => {
    const accounts = await client.listAccounts();
    const items = await inbox();
    expect(new Set(items.flatMap((c) => c.accountIds)).size).toBe(accounts.length);
    const keys = { heat: (c: ConversationSummary) => c.heat, priority: (c: ConversationSummary) => c.effectivePriority, date: (c: ConversationSummary) => Date.parse(c.lastMessageAt) };
    for (const sort of ['heat', 'priority', 'date'] as const) {
      const list = await inbox(sort);
      const firstFree = list.findIndex((c) => !c.pinned);
      expect(list.slice(firstFree).some((c) => c.pinned)).toBe(false);
      const values = list.slice(firstFree).map(keys[sort]);
      expect(values).toEqual([...values].sort((a, b) => b - a));
    }
  });

  it('pagine sans trou ni doublon', async () => {
    const all = (await inbox()).map((c) => c.id);
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await client.listConversations({ view: 'inbox', sort: 'heat', limit: 7, cursor });
      seen.push(...page.items.map((c) => c.id));
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    expect(seen).toEqual(all);
  });

  it('brouillons et envoyés de plusieurs comptes', async () => {
    expect(new Set((await client.listDrafts()).map((d) => d.accountId)).size).toBeGreaterThan(1);
    const sent = (await client.listMessages({ view: 'sent', limit: 200 })).items;
    expect(sent.every((m) => m.direction === 'out')).toBe(true);
    expect(new Set(sent.map((m) => m.accountId)).size).toBeGreaterThan(1);
  });
});

describe('couleur, priorité, chaleur', () => {
  it('la couleur choisie l’emporte, « héritée » suit le libellé', async () => {
    const conv = (await inbox()).find((c) => c.colorMode === 'inherit' && c.labelIds.length === 1)!;
    const label = (await client.listLabels()).find((l) => l.id === conv.labelIds[0])!;
    expect(conv.effectiveColor).toBe(label.effectiveColor);
    expect((await client.updateConversation(conv.id, { colorMode: 'manual', color: '#9333ea' })).effectiveColor).toBe('#9333ea');
    await client.updateConversation(conv.id, { colorMode: 'inherit' });
    await client.updateLabel(label.id, { colorMode: 'manual', color: '#123456' });
    expect((await client.getConversation(conv.id)).effectiveColor).toBe('#123456');
  });

  it('une priorité plus haute et des consultations réchauffent ; le temps refroidit', async () => {
    const conv = (await inbox()).find((c) => c.effectivePriority === 2 && c.heat < 60)!;
    const urgent = await client.updateConversation(conv.id, { priority: 4 });
    expect(urgent.effectivePriority).toBe(4);
    expect(urgent.heat).toBeGreaterThan(conv.heat);
    for (let i = 0; i < 4; i++) await client.recordConversationView(conv.id);
    const viewed = await client.getConversation(conv.id);
    expect(viewed.heat).toBeGreaterThan(urgent.heat);
    now += 10 * 86_400_000;
    expect((await client.getConversation(conv.id)).heat).toBeLessThan(viewed.heat);
  });
});

describe('règles', () => {
  it('se réordonnent, les absentes gardant leur place à la suite', async () => {
    const ids = (await client.listRules()).map((r) => r.id);
    expect(ids.length).toBeGreaterThan(2);
    const last = ids[ids.length - 1]!;
    await client.reorderRules([last]);
    expect((await client.listRules()).map((r) => r.id)).toEqual([last, ...ids.slice(0, -1)]);
  });
});

describe('regroupements', () => {
  it('poser puis retirer un libellé', async () => {
    const conv = await plain();
    const label = (await client.listLabels()).find((l) => !conv.labelIds.includes(l.id))!;
    expect((await client.addConversationLabel(conv.id, label.id)).labelIds).toContain(label.id);
    const inLabel = await client.listConversations({ view: `label:${label.id}`, sort: 'heat', limit: 200 });
    expect(inLabel.items.map((c) => c.id)).toContain(conv.id);
    expect((await client.removeConversationLabel(conv.id, label.id)).labelIds).not.toContain(label.id);
  });

  it('scinder puis fusionner conserve tous les messages', async () => {
    const conv = await client.getConversation((await plain(4)).id);
    const ids = conv.messages.slice(0, 2).map((m) => m.id);
    const created = await client.splitConversation(conv.id, ids);
    expect(created.messageCount).toBe(2);
    expect((await client.getConversation(conv.id)).messageCount).toBe(conv.messageCount - 2);
    const merged = await client.getConversation((await client.mergeConversations([conv.id, created.id])).id);
    expect(merged.messages.map((m) => m.id).sort()).toEqual(conv.messages.map((m) => m.id).sort());
  });

  it('archiver retire de la réception, « remettre » l’y ramène', async () => {
    const { id } = await plain();
    await client.conversationAction(id, { action: 'archive' });
    expect((await inbox()).map((c) => c.id)).not.toContain(id);
    await client.conversationAction(id, { action: 'moveToInbox' });
    expect((await inbox()).map((c) => c.id)).toContain(id);
  });
});

describe('écriture', () => {
  it('une réponse envoyée rejoint sa conversation et quitte les brouillons', async () => {
    const conv = await client.getConversation((await plain(2)).id);
    const target = [...conv.messages].reverse().find((m) => m.direction === 'in')!;
    const prepared = await client.prepareDraft('reply', target.id);
    expect(prepared.to.map((a) => a.address)).toContain(target.from.address);
    expect(prepared.accountId).toBe(target.accountId);
    const events: ServerEvent[] = [];
    client.subscribe((e) => events.push(e));
    const draft = await client.createDraft({ ...prepared, bodyText: 'Bien reçu.' });
    await client.sendDraft(draft.id);
    const after = await client.getConversation(conv.id);
    expect(after.messageCount).toBe(conv.messageCount + 1);
    expect(after.messages.at(-1)).toMatchObject({ direction: 'out' });
    expect((await client.listDrafts()).map((d) => d.id)).not.toContain(draft.id);
    expect(events.length).toBeGreaterThan(0);
  });
});

it('les réglages d’affichage sont fusionnés, pas remplacés', async () => {
  const saved = await client.updateSettings({ display: { ...DEFAULT_SETTINGS.display, density: 'compact' } });
  expect(saved.display).toMatchObject({ density: 'compact', previewLines: DEFAULT_SETTINGS.display.previewLines });
  expect((await client.getSettings()).heat).toEqual(DEFAULT_SETTINGS.heat);
});
