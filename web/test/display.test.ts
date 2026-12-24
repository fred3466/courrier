import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '@courrier/shared';
import type { Account, ConversationSummary, DisplaySettings, Label, MessageSummary } from '@courrier/shared';
import { buildRowModel, conversationRowSource, groupRows, heatBand, messageRowSource } from '../src/lib/display';
import type { RowContext } from '../src/lib/display';

const NOW = new Date(2026, 11, 24, 15, 0).getTime();
const label = (id: string, color: string) => ({ id, name: id.toUpperCase(), effectiveColor: color }) as Label;
const ctx: RowContext = {
  accounts: [{ id: 'a1', color: '#111111' }, { id: 'a2', color: '#222222' }] as Account[],
  labels: [label('l1', '#aa0000'), label('l2', '#00aa00'), label('l3', '#0000aa')],
  heat: DEFAULT_SETTINGS.heat,
  now: NOW,
};
const conv: ConversationSummary = {
  id: 'c1',
  title: 'Ravalement',
  participants: [{ name: 'Hélène Roux', address: 'helene@exemple.fr' }],
  accountIds: ['a2', 'a1'],
  messageCount: 4,
  unreadCount: 2,
  hasAttachments: true,
  hasDraft: false,
  flagged: false,
  lastMessageAt: new Date(NOW - 10 * 60_000).toISOString(),
  lastIncomingAt: new Date(NOW - 10 * 60_000).toISOString(),
  lastDirection: 'in',
  lastFrom: { name: 'Hélène Roux', address: 'helene@exemple.fr' },
  snippet: 'Bonjour',
  labelIds: ['l1', 'l2', 'l3', 'supprime'],
  priority: null,
  effectivePriority: 3,
  colorMode: 'inherit',
  color: null,
  effectiveColor: '#aa0000',
  heat: 71.6,
  pinned: false,
  muted: false,
  inInbox: true,
  identity: 'thread',
};
const model = (patch: Partial<DisplaySettings> = {}, over: Partial<ConversationSummary> = {}) =>
  buildRowModel(conversationRowSource({ ...conv, ...over }), { ...DEFAULT_SETTINGS.display, ...patch }, ctx);

describe('buildRowModel : chaque réglage agit sur la ligne', () => {
  it('réglages par défaut', () => {
    const m = model();
    expect(m).toMatchObject({ primary: 'Hélène Roux', secondary: 'Ravalement', color: '#aa0000', colorTarget: 'stripe', unread: true, extraChips: 1 });
    expect(m.chips.map((c) => c.id)).toEqual(['l1', 'l2']);
    expect(m.accountColors).toEqual(['#222222', '#111111']);
    expect(m.heat?.value).toBe(72);
    expect(m.priority?.level).toBe(3);
    expect(m.icons.attachment).toBe(true);
    expect(m.avatar?.initials).toBe('HR');
  });

  it('sujet en première ligne', () => {
    expect(model({ senderFirst: false })).toMatchObject({ primary: 'Ravalement', secondary: 'Hélène Roux' });
  });

  it('repères masqués un par un', () => {
    expect(model({ showAvatars: false }).avatar).toBeNull();
    expect(model({ showAccountStripe: false }).accountColors).toEqual([]);
    expect(model({ showHeatBar: false }).heat).toBeNull();
    expect(model({ showPriorityBadge: false }).priority).toBeNull();
    expect(model({ showAttachmentIcon: false }).icons.attachment).toBe(false);
    expect(model({ showLabelChips: false })).toMatchObject({ chips: [], extraChips: 0, chipsPlace: null });
    expect(model({ previewLines: 0 }).preview).toBe('');
  });

  it('la priorité normale n’affiche pas de badge', () => {
    expect(model({}, { effectivePriority: 2 }).priority).toBeNull();
  });

  it('les pastilles se placent selon la densité et l’aperçu', () => {
    expect(model().chipsPlace).toBe('inline');
    expect(model({ previewLines: 3 }).chipsPlace).toBe('below');
    expect(model({ density: 'comfortable' }).chipsPlace).toBe('below');
    const tight = model({ density: 'compact', previewLines: 0 });
    expect(tight).toMatchObject({ chipsPlace: 'subject', extraChips: 2 });
    expect(tight.chips).toHaveLength(1);
  });

  it('dates relatives ou absolues', () => {
    expect(model().dateText).toBe('10 min');
    expect(model({ dateFormat: 'absolute' }).dateText).not.toBe('10 min');
  });
});

describe('messageRowSource', () => {
  it('un envoi à plat montre ses destinataires et hérite de sa conversation', () => {
    const message = {
      id: 'm1', conversationId: 'c1', accountId: 'a1', direction: 'out', subject: '', snippet: '', date: conv.lastMessageAt,
      from: { address: 'moi@exemple.fr' }, to: [{ name: 'Karim', address: 'k@exemple.fr' }], cc: [], flags: { seen: true, flagged: false, draft: false },
      hasAttachments: false, labelIds: ['l3'],
    } as unknown as MessageSummary;
    const source = messageRowSource(message, { ...conv, labelIds: ['l1'] }, ctx.accounts);
    expect(source).toMatchObject({ who: 'À : Karim', title: '(sans objet)', color: '#aa0000', unreadCount: 0, labelIds: ['l1', 'l3'], effectivePriority: 3 });
    expect(messageRowSource(message, undefined, ctx.accounts).color).toBe('#111111');
  });
});

describe('groupRows', () => {
  const item = (heat: number, effectivePriority: 0 | 1 | 2 | 3 | 4, daysAgo: number, pinned = false) => ({ heat, effectivePriority, pinned, date: new Date(NOW - daysAgo * 86_400_000).toISOString() });
  const items = [item(20, 2, 9, true), item(80, 4, 0), item(45, 2, 1), item(5, 2, 40)];

  it('sans regroupement : un seul groupe sans intertitre', () => {
    expect(groupRows(items, { enabled: false, sort: 'heat', now: NOW })).toEqual([{ key: 'all', title: null, items }]);
  });
  it('le regroupement suit le tri, épinglées en tête', () => {
    const titles = (sort: 'heat' | 'priority' | 'date') => groupRows(items, { enabled: true, sort, now: NOW }).map((g) => g.title);
    expect(titles('heat')).toEqual(['Épinglées', 'Chaud', 'Tiède', 'Froid']);
    expect(titles('priority')).toEqual(['Épinglées', 'Priorité urgente', 'Priorité normale']);
    expect(titles('date').slice(0, 2)).toEqual(['Épinglées', "Aujourd'hui"]);
  });
  it('paliers de chaleur', () => {
    expect([heatBand(60), heatBand(59.9), heatBand(30), heatBand(29)]).toEqual(['hot', 'warm', 'warm', 'cold']);
  });
});
