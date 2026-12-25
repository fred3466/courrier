import { describe, expect, it } from 'vitest';
import { BUILTIN_PRESETS, DEFAULT_SETTINGS, displayErrors, lineOrderOf, lookOf, lookPatch, mergeSettings, sameLook } from '@courrier/shared';
import type { Account, ConversationSummary, DisplaySettings, Label, MessageSummary, Settings } from '@courrier/shared';
import { MIN_CONTRAST, THEME_ROW, contrast, inksOn, readableOn } from '../src/lib/contrast';
import { buildRowModel, conversationRowSource, messageRowSource, subjectContrast } from '../src/lib/display';
import type { RowContext } from '../src/lib/display';
import { formatListDate } from '../src/lib/format';
import { LookHistory, applyPreset, freeName, isModified, moveLine, nameProblem, overwrite, remove, rename, saveAs } from '../src/lib/look-editor';
import { previewSamples } from '../src/lib/samples';
import { DemoClient } from '../src/api/demo';

const NOW = new Date(2026, 11, 24, 15, 0).getTime();
const DEFAULTS = DEFAULT_SETTINGS.display;
const accounts = [
  { id: 'a1', color: '#0891b2', email: 'camille@exemple.fr', label: 'Perso' },
  { id: 'a2', color: '#ca8a04', email: 'pro@exemple.org', label: 'Pro' },
] as Account[];
const ctx: RowContext = { accounts, labels: [] as Label[], heat: DEFAULT_SETTINGS.heat, now: NOW, theme: 'dark' };
const conv = {
  id: 'c1', title: 'Ravalement', snippet: 'Bonjour', messageCount: 4, unreadCount: 2, accountIds: ['a1', 'a2'], labelIds: [],
  participants: [{ name: 'Hélène Roux', address: 'helene@exemple.fr' }, { address: 'karim@exemple.fr' }],
  lastFrom: { address: 'helene@exemple.fr' }, lastDirection: 'in', lastMessageAt: new Date(2026, 11, 23, 9, 5).toISOString(),
  effectivePriority: 4, effectiveColor: '#aa0000', heat: 90, hasAttachments: true, flagged: true, pinned: false, muted: false, hasDraft: false,
  size: 178_000, lastFolder: { accountId: 'a2', role: 'other', name: 'Chantier' },
} as unknown as ConversationSummary;
const preset = (id: string) => BUILTIN_PRESETS.find((p) => p.id === id)!;
const display = (patch: Partial<DisplaySettings> = {}): DisplaySettings => ({ ...DEFAULTS, ...patch });
const model = (patch: Partial<DisplaySettings> = {}, over: Partial<ConversationSummary> = {}, theme: 'light' | 'dark' = 'dark') =>
  buildRowModel(conversationRowSource({ ...conv, ...over }), display(patch), { ...ctx, theme });

describe('compatibilité des réglages déjà enregistrés', () => {
  it('des réglages d’avant restent valides et gardent leur rendu', () => {
    const old = { theme: 'dark', density: 'compact', senderFirst: false, dateFormat: 'absolute', colorTarget: 'dot' };
    const merged = mergeSettings<Settings>(DEFAULT_SETTINGS, { display: old }).display;
    expect(displayErrors(merged)).toEqual([]);
    expect(lineOrderOf(merged)).toEqual(['subject', 'who', 'preview']);
    expect(isModified(merged)).toBe(true);
  });
  it('champs récents absents : la ligne se dessine quand même', () => {
    const { rowColors: _a, textScale: _b, accountTab: _c, ...partial } = DEFAULTS;
    expect(buildRowModel(conversationRowSource(conv), partial as DisplaySettings, ctx).tab).toBeNull();
  });
  it('« Courrier » est exactement le réglage par défaut', () => {
    expect(isModified(DEFAULTS)).toBe(false);
    expect(sameLook(lookOf(DEFAULTS), preset('courrier').look)).toBe(true);
  });
  it('les trois préréglages sont valides et ne touchent ni au thème, ni au tri, ni aux balayages', () => {
    for (const p of BUILTIN_PRESETS) {
      expect(displayErrors({ ...DEFAULTS, ...lookPatch(p.look, p.id) })).toEqual([]);
      for (const k of ['theme', 'fontScale', 'defaultSort', 'inboxMode', 'swipeLeft', 'presets']) expect(applyPreset(p)).not.toHaveProperty(k);
    }
  });
});

describe('ligne « Classique »', () => {
  const look = preset('classic').look;
  it('sujet, puis nom et adresse, onglet, taille, date absolue, étoile', () => {
    const m = model(look);
    expect(m).toMatchObject({
      order: ['subject', 'who', 'preview'], primary: 'Ravalement', secondary: 'Hélène Roux <helene@exemple.fr>', whoExtra: 1,
      tab: { text: 'pro@exemple.org : Chantier', color: '#ca8a04' }, size: { text: '174 Ko', place: 'tab' }, dateText: '23 déc.', datePlace: 'column',
      star: { on: true }, corner: null, colorTarget: 'none', avatar: null, heat: null, subjectColor: '#00ff00', subjectBold: true,
    });
    expect(m.icons.flagged).toBe(false);
  });
  it('lu et non lu, clair et sombre ont chacun leurs couleurs', () => {
    expect(model(look, { unreadCount: 0 })).toMatchObject({ subjectColor: '#ffffff', subjectBold: false, surface: { background: '#303030' } });
    expect(model(look, {}, 'light').surface?.background).toBe('#ffffff');
  });
  it('couleur de conversation et chaleur s’y ajoutent par le liseré et la barre ; aucun préréglage n’a de marqueur de coin', () => {
    expect(model({ ...look, colorTarget: 'stripe', showHeatBar: true })).toMatchObject({ color: '#aa0000', colorTarget: 'stripe', heat: { value: 90 }, tab: { color: '#ca8a04' } });
    expect(BUILTIN_PRESETS.map((p) => p.look.cornerMarker)).toEqual(['none', 'none', 'none']);
  });
  it('en sourdine, la couleur vive s’efface', () => {
    expect(model(look, { muted: true }).subjectColor).toBeNull();
  });
  it('message à plat : son compte, son dossier, sa taille ; un envoi dit « À : »', () => {
    const message = {
      id: 'm1', conversationId: 'c1', accountId: 'a1', folderRole: 'sent', folderName: 'Sent', direction: 'out', subject: 'S', snippet: '', date: conv.lastMessageAt, size: 491,
      from: { address: 'camille@exemple.fr' }, to: [{ name: 'Karim', address: 'karim@exemple.fr' }], cc: [], flags: { seen: true, flagged: false, draft: false }, hasAttachments: false, labelIds: [],
    } as unknown as MessageSummary;
    const m = buildRowModel(messageRowSource(message, undefined, accounts), display(look), ctx);
    expect(m).toMatchObject({ secondary: 'À : Karim <karim@exemple.fr>', tab: { text: 'camille@exemple.fr : Envoyés' }, size: { text: '491 o' }, order: ['subject', 'who'] });
  });
});

describe('réglages un à un', () => {
  it('onglet, expéditeur, date', () => {
    expect(model({ accountTab: 'name' }).tab?.text).toBe('Pro');
    expect(model({ accountTab: 'address' }).tab?.text).toBe('pro@exemple.org');
    expect(model({ senderFormat: 'address' }).primary).toBe('helene@exemple.fr');
    expect(formatListDate(conv.lastMessageAt, 'absoluteTime', NOW)).toBe('23 déc. 09:05');
    expect(formatListDate(new Date(NOW - 60_000).toISOString(), 'absolute', NOW)).toBe('14:59');
  });
  it('taille inconnue : rien plutôt qu’un zéro', () => {
    expect(model({ sizePlace: 'tab' }, { size: undefined }).size).toBeNull();
  });
  it('ordre libre, aperçu fixe ou selon le contenu', () => {
    expect(model({ lineOrder: ['preview', 'subject', 'who'] })).toMatchObject({ order: ['preview', 'subject', 'who'], primary: 'Ravalement' });
    expect(model({ previewLines: 2 }, { snippet: '' }).order).toEqual(['who', 'subject']);
    expect(model({ previewLines: 2, previewHeight: 'fixed' }, { snippet: '' }).order).toContain('preview');
  });
  it('marqueur de coin et origine de la couleur', () => {
    expect(model({ cornerMarker: 'priority' }).corner).toBe('#dc2626');
    expect(model({ cornerMarker: 'priority' }, { effectivePriority: 2 }).corner).toBeNull();
    expect(model({ cornerMarker: 'unread' }, { unreadCount: 0 }).corner).toBeNull();
    expect(model({ cornerMarker: 'heat' }).corner).toBe(model().heat?.color);
    expect(model({ colorSource: 'account' }).color).toBe('#0891b2');
  });
  it('compteurs masqués sans perdre l’état non lu', () => {
    expect(model({ showUnreadCount: false, showMessageCount: false })).toMatchObject({ unread: true, unreadCount: 0, messageCount: 0 });
  });
});

describe('contraste', () => {
  it('mesure et corrige', () => {
    expect(contrast('#000000', '#ffffff')).toBeCloseTo(21, 1);
    expect(contrast('#00ff00', '#ffffff')).toBeLessThan(MIN_CONTRAST);
    expect(contrast(readableOn('#00ff00', '#ffffff'), '#ffffff')).toBeGreaterThanOrEqual(MIN_CONTRAST);
  });
  it('les textes restent lisibles sur n’importe quel fond choisi', () => {
    for (const bg of ['#000000', '#303030', '#777777', '#7f7f00', '#dbeafe', '#ffffff', '#ff0000']) {
      for (const ink of Object.values(inksOn(bg))) expect(contrast(ink, bg)).toBeGreaterThanOrEqual(MIN_CONTRAST);
    }
  });
  it('les couleurs du thème et des préréglages passent', () => {
    for (const colors of [DEFAULTS.rowColors, preset('classic').look.rowColors]) {
      for (const t of ['light', 'dark'] as const) for (const s of ['unread', 'read'] as const) expect(subjectContrast(colors, t, s).ratio).toBeGreaterThanOrEqual(MIN_CONTRAST);
    }
    expect(contrast(THEME_ROW.light.read.subject, THEME_ROW.light.read.background)).toBeGreaterThan(MIN_CONTRAST);
  });
});

describe('préréglages de l’utilisateur', () => {
  it('appliquer, ajuster, enregistrer, renommer, mettre à jour, supprimer', () => {
    let d = display(applyPreset(preset('classic')));
    expect(isModified(d)).toBe(false);
    d = { ...d, previewLines: 1 };
    expect(isModified(d)).toBe(true);
    d = { ...d, ...saveAs(d, 'p1', ' La mienne ') };
    expect([isModified(d), d.presets[0]?.name, d.presetId]).toEqual([false, 'La mienne', 'p1']);
    d = { ...d, ...rename(d, 'p1', 'Autre') };
    d = { ...d, showAvatars: true };
    d = { ...d, ...overwrite(d) };
    expect([isModified(d), d.presets[0]?.look.showAvatars, d.presets[0]?.name]).toEqual([false, true, 'Autre']);
    expect(displayErrors(d)).toEqual([]);
    d = { ...d, ...remove(d, 'p1') };
    expect([d.presets.length, d.presetId, d.previewLines]).toEqual([0, 'courrier', 1]);
  });
  it('noms', () => {
    expect(freeName('Classique', ['classique', 'Classique 2'])).toBe('Classique 3');
    expect(nameProblem('  ', [])).not.toBeNull();
    expect(nameProblem('compact', ['Compact'])).not.toBeNull();
    expect(nameProblem('Voiture', ['Compact'])).toBeNull();
  });
  it('retour en arrière : étape par étape, curseur regroupé, réglages voisins intacts', () => {
    const h = new LookHistory();
    let d = display();
    const set = (patch: Partial<DisplaySettings>, at: number) => {
      h.record(d, patch, at);
      d = mergeSettings(d, patch);
    };
    set(applyPreset(preset('classic')), 0);
    set({ textScale: { subject: 1, who: 1, preview: 1 } }, 5000);
    set({ textScale: { subject: 1.2, who: 1, preview: 1 } }, 5100);
    expect(h.size).toBe(2);
    d = { ...d, inboxMode: 'messages' };
    d = mergeSettings(d, h.undo());
    expect(d.textScale).toEqual(preset('classic').look.textScale);
    d = mergeSettings(d, h.undo());
    expect([isModified(d), d.presetId, d.inboxMode, h.undo()]).toEqual([false, 'courrier', 'messages', undefined]);
  });
  it('déplacer une ligne', () => {
    expect(moveLine(['who', 'subject', 'preview'], 'preview', 0)).toEqual(['preview', 'who', 'subject']);
    expect(moveLine(['who', 'subject', 'preview'], 'who', 9)).toEqual(['subject', 'preview', 'who']);
  });
});

describe('démonstration', () => {
  it('fournit taille et dossier, et garde les préréglages', async () => {
    const demo = new DemoClient({ now: () => NOW, latencyMs: 0, autoIncoming: false });
    const list = (await demo.listConversations({ view: 'inbox', sort: 'date', limit: 50 })).items;
    expect(list.every((c) => (c.size ?? 0) > 1000 && c.lastFolder?.name)).toBe(true);
    const detail = await demo.getConversation(list[0]!.id);
    expect(detail.messages.at(-1)?.size).toBe(list[0]!.size);
    expect((await demo.getMessage(detail.messages.at(-1)!.id)).size).toBe(list[0]!.size);
    const samples = previewSamples(list, await demo.listAccounts(), await demo.listLabels(), NOW);
    expect(samples.map((s) => s.unreadCount > 0)).toEqual([true, false]);
    await demo.updateSettings({ display: { presetId: 'p1', presets: [{ id: 'p1', name: 'A', look: preset('classic').look }] } });
    expect((await demo.getSettings()).display.presets).toHaveLength(1);
  });
  it('réception vide : deux exemples fictifs', () => {
    expect(previewSamples([], accounts, [], NOW).map((s) => s.id)).toEqual(['exemple-non-lu', 'exemple-lu']);
  });
});
