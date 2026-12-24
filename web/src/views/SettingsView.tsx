/** Réglages : sommaire, puis Affichage et Chaleur avec aperçu en direct. Les autres rubriques arrivent en phase 5. */
import { useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { DEFAULT_SETTINGS, heatColor } from '@courrier/shared';
import type { ConversationSummary, DisplaySettings, HeatSettings, Priority, RuleInput, RulePreview, SortMode, SwipeAction } from '@courrier/shared';
import { errorMessage } from '../api/errors';
import { ConversationRow } from '../components/ConversationRow';
import { Icon } from '../components/Icon';
import type { IconName } from '../components/Icon';
import { EmptyState, ErrorState, Field, IconButton, Segmented, Spinner, Switch } from '../components/ui';
import { colorVar } from '../lib/color';
import { SORT_NAMES, SWIPE_ACTION_NAMES, buildRowModel, conversationRowSource } from '../lib/display';
import type { RowContext } from '../lib/display';
import { formatAgo, plural } from '../lib/format';
import { explainHeat } from '../lib/heat-explain';
import type { HeatPartKey } from '../lib/heat-explain';
import { useApp, useClient, useNav, useShell, useStore } from '../state/context';
import type { SettingsSection } from '../state/nav';

const SECTIONS: Array<{ id: SettingsSection; icon: IconName; title: string; text: string; ready: boolean }> = [
  { id: 'display', icon: 'layers', title: 'Affichage', text: 'Densité, contenu des lignes, couleurs, balayages', ready: true },
  { id: 'heat', icon: 'flame', title: 'Chaleur et couleurs', text: 'Ce qui fait monter une conversation, et à quelle vitesse elle refroidit', ready: true },
  { id: 'accounts', icon: 'at', title: 'Comptes', text: 'Ajouter, modifier, synchroniser', ready: false },
  { id: 'rules', icon: 'wand', title: 'Règles', text: 'Alimenter seuls les libellés et les conversations', ready: false },
  { id: 'notifications', icon: 'bell', title: 'Priorités et notifications', text: 'Qui a le droit de vous déranger, et quand', ready: false },
  { id: 'interop', icon: 'plug', title: 'Interopérabilité', text: 'Jetons, webhooks, actions vers vos autres logiciels', ready: false },
];

export function SettingsView({ active }: { active?: SettingsSection }) {
  const nav = useNav();
  const shell = useShell();
  const auth = useApp((s) => s.auth);
  const demo = useApp((s) => s.demo);
  const accounts = useApp((s) => s.accounts);
  return (
    <section className="view" aria-label="Réglages">
      <header className="topbar">
        <IconButton icon="menu" label="Menu" className="menu-btn" onClick={shell.openDrawer} />
        <div className="topbar-title">
          <h1>Réglages</h1>
        </div>
      </header>
      <div className="scroll">
        <ul className="settings-menu">
          {SECTIONS.map((s) => (
            <li key={s.id}>
              <button
                type="button"
                className={active === s.id ? 'is-active' : ''}
                onClick={() => nav.go({ name: 'settings-section', section: s.id })}
              >
                <Icon name={s.icon} />
                <span className="settings-menu-text">
                  <strong>{s.title}</strong>
                  <small>{s.id === 'accounts' && accounts.length > 0 ? `${plural(accounts.length, 'compte réuni', 'comptes réunis')}` : s.text}</small>
                </span>
                {s.ready ? null : <span className="soon">bientôt</span>}
                <Icon name="chevronRight" size={18} />
              </button>
            </li>
          ))}
        </ul>
        <p className="settings-foot">
          Courrier {auth?.version ?? ''}
          {demo ? ' : démonstration, données fictives' : ''}
        </p>
      </div>
    </section>
  );
}

function SectionShell(props: { title: string; children: ReactNode; onReset?: () => void }) {
  const nav = useNav();
  return (
    <section className="view settings" aria-label={props.title}>
      <header className="topbar">
        <IconButton icon="back" label="Retour" onClick={() => nav.back()} />
        <div className="topbar-title">
          <h1>{props.title}</h1>
        </div>
        {props.onReset ? (
          <button type="button" className="btn is-quiet is-small" onClick={props.onReset}>
            Réinitialiser
          </button>
        ) : null}
      </header>
      <div className="scroll settings-scroll">{props.children}</div>
    </section>
  );
}

// ───────────────────────────── Affichage ─────────────────────────────

const hoursAgo = (h: number): string => new Date(Date.now() - h * 3_600_000).toISOString();

/** Exemples utilisés si la réception est vide. */
function sampleConversations(accountIds: string[], labelIds: string[]): ConversationSummary[] {
  const base = {
    accountIds: accountIds.slice(0, 1),
    hasDraft: false,
    colorMode: 'inherit' as const,
    color: null,
    muted: false,
    inInbox: true,
    identity: 'thread' as const,
    lastDirection: 'in' as const,
  };
  return [
    {
      ...base,
      id: 'ex1',
      title: 'Point bloquant avant la mise en production',
      participants: [{ name: 'Sophie Lambert', address: 'sophie@exemple.fr' }, { name: 'Karim Benali', address: 'karim@exemple.fr' }],
      messageCount: 9,
      unreadCount: 2,
      hasAttachments: true,
      flagged: false,
      lastMessageAt: hoursAgo(0.6),
      lastIncomingAt: hoursAgo(0.6),
      snippet: "Je peux fournir deux exemples d'ici une heure, si ça t'aide. Dis-moi ce qui t'arrange le mieux.",
      lastFrom: { name: 'Karim Benali', address: 'karim@exemple.fr' },
      labelIds: labelIds.slice(0, 2),
      priority: 4,
      effectivePriority: 4,
      effectiveColor: '#ea580c',
      heat: 92,
      pinned: true,
    },
    {
      ...base,
      id: 'ex2',
      title: 'Repas de dimanche : qui apporte quoi ?',
      participants: [{ name: 'Françoise Martin', address: 'francoise@exemple.fr' }],
      messageCount: 4,
      unreadCount: 1,
      hasAttachments: false,
      flagged: true,
      lastMessageAt: hoursAgo(5),
      lastIncomingAt: hoursAgo(5),
      snippet: 'On sera finalement onze à table. Tu peux prévoir un peu plus de saumon et un grand plat ?',
      lastFrom: { name: 'Françoise Martin', address: 'francoise@exemple.fr' },
      labelIds: labelIds.slice(2, 3),
      priority: null,
      effectivePriority: 3,
      effectiveColor: '#db2777',
      heat: 58,
      pinned: false,
    },
    {
      ...base,
      id: 'ex3',
      title: 'Votre facture de décembre est disponible',
      participants: [{ name: 'Énergie Soleil', address: 'facturation@exemple.fr' }],
      messageCount: 1,
      unreadCount: 0,
      hasAttachments: true,
      flagged: false,
      lastMessageAt: hoursAgo(52),
      lastIncomingAt: hoursAgo(52),
      snippet: "Votre facture s'élève à 94,17 € TTC. Elle sera prélevée le 8 janvier.",
      lastFrom: { name: 'Énergie Soleil', address: 'facturation@exemple.fr' },
      labelIds: labelIds.slice(3, 4),
      priority: null,
      effectivePriority: 2,
      effectiveColor: '#ca8a04',
      heat: 21,
      pinned: false,
    },
  ];
}

const SWIPE_OPTIONS: SwipeAction[] = ['none', 'archive', 'trash', 'toggleRead', 'flag', 'label', 'priority'];

export function SettingsDisplay() {
  const client = useClient();
  const store = useStore();
  const display = useApp((s) => s.settings.display);
  const heat = useApp((s) => s.settings.heat);
  const accounts = useApp((s) => s.accounts);
  const labels = useApp((s) => s.labels);
  const now = useApp((s) => s.now);
  const [real, setReal] = useState<ConversationSummary[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    client
      .listConversations({ view: 'inbox', sort: 'heat', limit: 3 })
      .then((page) => !cancelled && setReal(page.items))
      .catch(() => !cancelled && setReal([]));
    return () => {
      cancelled = true;
    };
  }, [client]);

  const samples = useMemo(
    () =>
      real && real.length >= 3
        ? real.slice(0, 3)
        : sampleConversations(
            accounts.map((a) => a.id),
            labels.map((l) => l.id),
          ),
    [real, accounts, labels],
  );
  const ctx: RowContext = useMemo(() => ({ accounts, labels, heat, now }), [accounts, labels, heat, now]);
  const set = (patch: Partial<DisplaySettings>) => store.setDisplay(patch);

  return (
    <SectionShell title="Affichage" onReset={() => store.setDisplay(DEFAULT_SETTINGS.display)}>
      <div className="preview" aria-label="Aperçu de la liste">
        <div className="preview-list">
          {samples.map((conv) => (
            <ConversationRow key={conv.id} model={buildRowModel(conversationRowSource(conv), display, ctx)} inert />
          ))}
        </div>
      </div>

      <h2 className="settings-title">Apparence</h2>
      <div className="settings-group">
        <Field label="Thème" stacked>
          <Segmented
            label="Thème"
            value={display.theme}
            options={[
              { value: 'system', label: 'Système' },
              { value: 'light', label: 'Clair' },
              { value: 'dark', label: 'Sombre' },
            ]}
            onChange={(theme) => set({ theme })}
          />
        </Field>
        <Field label="Densité" stacked>
          <Segmented
            label="Densité"
            value={display.density}
            options={[
              { value: 'compact', label: 'Compacte' },
              { value: 'normal', label: 'Normale' },
              { value: 'comfortable', label: 'Aérée' },
            ]}
            onChange={(density) => set({ density })}
          />
        </Field>
        <Field label="Taille du texte" hint={`${Math.round(display.fontScale * 100)} %`} stacked>
          <input
            type="range"
            min={0.85}
            max={1.3}
            step={0.05}
            value={display.fontScale}
            aria-label="Taille du texte"
            onChange={(e) => set({ fontScale: Number(e.target.value) })}
          />
        </Field>
      </div>

      <h2 className="settings-title">Contenu des lignes</h2>
      <div className="settings-group">
        <Field label="Première ligne" stacked>
          <Segmented
            label="Première ligne"
            value={display.senderFirst ? 'sender' : 'subject'}
            options={[
              { value: 'sender', label: 'Expéditeur' },
              { value: 'subject', label: 'Sujet' },
            ]}
            onChange={(v) => set({ senderFirst: v === 'sender' })}
          />
        </Field>
        <Field label="Lignes d'aperçu du contenu" stacked>
          <Segmented<number>
            label="Lignes d'aperçu"
            value={display.previewLines}
            options={[
              { value: 0, label: 'Aucune' },
              { value: 1, label: '1' },
              { value: 2, label: '2' },
              { value: 3, label: '3' },
            ]}
            onChange={(v) => set({ previewLines: v as DisplaySettings['previewLines'] })}
          />
        </Field>
        <Switch label="Avatars" hint="Initiales de l'interlocuteur ; un appui dessus sélectionne" checked={display.showAvatars} onChange={(v) => set({ showAvatars: v })} />
        <Switch label="Pastilles de libellés" checked={display.showLabelChips} onChange={(v) => set({ showLabelChips: v })} />
        <Switch label="Icône de pièce jointe" checked={display.showAttachmentIcon} onChange={(v) => set({ showAttachmentIcon: v })} />
        <Field label="Dates" stacked>
          <Segmented
            label="Format des dates"
            value={display.dateFormat}
            options={[
              { value: 'relative', label: 'Relatives' },
              { value: 'absolute', label: 'Absolues' },
            ]}
            onChange={(dateFormat) => set({ dateFormat })}
          />
        </Field>
      </div>

      <h2 className="settings-title">Couleurs et repères</h2>
      <div className="settings-group">
        <Field label="Couleur de la conversation" hint="Celle du libellé principal, sauf choix contraire" stacked>
          <Segmented
            label="Rendu de la couleur"
            value={display.colorTarget}
            options={[
              { value: 'stripe', label: 'Liseré' },
              { value: 'background', label: 'Fond' },
              { value: 'dot', label: 'Point' },
            ]}
            onChange={(colorTarget) => set({ colorTarget })}
          />
        </Field>
        <Switch label="Liseré de compte" hint="À droite : la couleur du compte qui a reçu le courrier" checked={display.showAccountStripe} onChange={(v) => set({ showAccountStripe: v })} />
        <Switch label="Barre de chaleur" hint="Sous chaque ligne : plus elle est longue, plus c'est chaud" checked={display.showHeatBar} onChange={(v) => set({ showHeatBar: v })} />
        <Switch label="Badge de priorité" hint="Masqué quand la priorité est normale" checked={display.showPriorityBadge} onChange={(v) => set({ showPriorityBadge: v })} />
      </div>

      <h2 className="settings-title">Organisation</h2>
      <div className="settings-group">
        <Field label="Tri par défaut" stacked>
          <Segmented<SortMode>
            label="Tri par défaut"
            value={display.defaultSort}
            options={[
              { value: 'heat', label: SORT_NAMES.heat },
              { value: 'priority', label: SORT_NAMES.priority },
              { value: 'date', label: SORT_NAMES.date },
            ]}
            onChange={(defaultSort) => set({ defaultSort })}
          />
        </Field>
        <Field label="Réception" stacked>
          <Segmented
            label="Mode de la réception"
            value={display.inboxMode}
            options={[
              { value: 'conversations', label: 'Conversations', icon: 'layers' },
              { value: 'messages', label: 'Messages à plat', icon: 'list' },
            ]}
            onChange={(inboxMode) => set({ inboxMode })}
          />
        </Field>
        <Switch label="Intertitres de regroupement" hint="Par date, par priorité ou par palier de chaleur, selon le tri" checked={display.groupByDate} onChange={(v) => set({ groupByDate: v })} />
      </div>

      <h2 className="settings-title">Balayages</h2>
      <div className="settings-group">
        <Field label="Vers la gauche">
          <select value={display.swipeLeft} aria-label="Balayage vers la gauche" onChange={(e) => set({ swipeLeft: e.target.value as SwipeAction })}>
            {SWIPE_OPTIONS.map((a) => (
              <option key={a} value={a}>
                {SWIPE_ACTION_NAMES[a]}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Vers la droite">
          <select value={display.swipeRight} aria-label="Balayage vers la droite" onChange={(e) => set({ swipeRight: e.target.value as SwipeAction })}>
            {SWIPE_OPTIONS.map((a) => (
              <option key={a} value={a}>
                {SWIPE_ACTION_NAMES[a]}
              </option>
            ))}
          </select>
        </Field>
      </div>
    </SectionShell>
  );
}

// ───────────────────────────── Chaleur et couleurs ─────────────────────────────

interface Scenario {
  title: string;
  hours: number;
  unread: number;
  views: number;
  viewsHoursAgo: number;
  priority: Priority;
}

const SCENARIOS: Scenario[] = [
  { title: 'Reçu il y a 1 h, 2 non-lus, priorité haute', hours: 1, unread: 2, views: 1, viewsHoursAgo: 20, priority: 3 },
  { title: 'Reçu il y a 2 jours, lu, ouvert 6 fois cette semaine', hours: 48, unread: 0, views: 6, viewsHoursAgo: 3, priority: 2 },
  { title: 'Reçu il y a 5 jours, 1 non-lu, jamais ouvert', hours: 120, unread: 1, views: 0, viewsHoursAgo: 0, priority: 2 },
  { title: "Lettre d'information d'hier, priorité basse", hours: 26, unread: 1, views: 0, viewsHoursAgo: 0, priority: 1 },
];

const PART_COLORS: Record<HeatPartKey, string> = {
  recency: 'var(--part-1)',
  unread: 'var(--part-2)',
  views: 'var(--part-3)',
  priority: 'var(--part-4)',
};

const WEIGHTS: Array<{ key: keyof HeatSettings & `${string}Weight`; part: HeatPartKey; label: string; hint: string }> = [
  { key: 'recencyWeight', part: 'recency', label: 'Fraîcheur', hint: 'Un message vient d’arriver' },
  { key: 'unreadWeight', part: 'unread', label: 'Non-lus', hint: 'Il reste des messages à lire' },
  { key: 'viewsWeight', part: 'views', label: 'Consultations', hint: 'Vous y revenez souvent' },
  { key: 'priorityWeight', part: 'priority', label: 'Priorité', hint: 'La priorité de la conversation ou de ses libellés' },
];

export function SettingsHeat() {
  const store = useStore();
  const heat = useApp((s) => s.settings.heat);
  const now = Date.now();
  const sum = heat.recencyWeight + heat.unreadWeight + heat.viewsWeight + heat.priorityWeight || 1;
  const set = (patch: Partial<HeatSettings>) => store.setHeat(patch);

  const rows = SCENARIOS.map((sc) => {
    const at = new Date(now - sc.hours * 3_600_000).toISOString();
    const explanation = explainHeat(
      {
        heat: 0,
        lastIncomingAt: at,
        lastMessageAt: at,
        unreadCount: sc.unread,
        effectivePriority: sc.priority,
        viewScore: sc.views,
        viewScoreAt: sc.views > 0 ? new Date(now - sc.viewsHoursAgo * 3_600_000).toISOString() : null,
      },
      heat,
      now,
    );
    return { sc, explanation };
  }).sort((a, b) => b.explanation.heat - a.explanation.heat);

  return (
    <SectionShell title="Chaleur et couleurs" onReset={() => store.setHeat(DEFAULT_SETTINGS.heat)}>
      <div className="preview heat-preview" aria-label="Aperçu : classement de quatre conversations types">
        <ol>
          {rows.map(({ sc, explanation }) => {
            const color = heatColor(explanation.heat, heat);
            return (
              <li key={sc.title} style={colorVar(color)}>
                <span className="heat-score" style={{ color }}>
                  {Math.round(explanation.heat)}
                </span>
                <span className="heat-case">
                  <span>{sc.title}</span>
                  <span className="heat-stack" aria-hidden="true">
                    {explanation.parts.map((p) => (
                      <span key={p.key} style={{ width: `${p.points}%`, background: PART_COLORS[p.key] }} />
                    ))}
                  </span>
                </span>
              </li>
            );
          })}
        </ol>
      </div>

      <h2 className="settings-title">Ce qui réchauffe</h2>
      <div className="settings-group">
        {WEIGHTS.map((w) => (
          <Field key={w.key} label={w.label} hint={`${w.hint} : ${Math.round((heat[w.key] / sum) * 100)} % du score`} stacked>
            <div className="weight-row">
              <span className="weight-key" style={{ background: PART_COLORS[w.part] }} aria-hidden="true" />
              <input type="range" min={0} max={1} step={0.05} value={heat[w.key]} aria-label={`Poids : ${w.label}`} onChange={(e) => set({ [w.key]: Number(e.target.value) })} />
            </div>
          </Field>
        ))}
      </div>

      <h2 className="settings-title">Ce qui refroidit</h2>
      <div className="settings-group">
        <Field
          label="Fraîcheur d'un message"
          hint={`Divisée par deux toutes les ${heat.recencyHalfLifeHours < 48 ? `${heat.recencyHalfLifeHours} h` : `${Math.round((heat.recencyHalfLifeHours / 24) * 10) / 10} jours`.replace('.', ',')}`}
          stacked
        >
          <input type="range" min={6} max={168} step={6} value={heat.recencyHalfLifeHours} aria-label="Demi-vie de la fraîcheur, en heures" onChange={(e) => set({ recencyHalfLifeHours: Number(e.target.value) })} />
        </Field>
        <Field label="Souvenir des consultations" hint={`Divisé par deux tous les ${plural(heat.viewsHalfLifeDays, 'jour', 'jours')}`} stacked>
          <input type="range" min={1} max={30} step={1} value={heat.viewsHalfLifeDays} aria-label="Demi-vie des consultations, en jours" onChange={(e) => set({ viewsHalfLifeDays: Number(e.target.value) })} />
        </Field>
      </div>

      <h2 className="settings-title">Dégradé des couleurs automatiques</h2>
      <div className="settings-group">
        <div className="gradient-bar is-plain" style={{ background: `linear-gradient(90deg, ${heat.coldColor}, ${heat.warmColor}, ${heat.hotColor})` }} />
        <div className="gradient-stops">
          {(
            [
              ['coldColor', 'Froid'],
              ['warmColor', 'Tiède'],
              ['hotColor', 'Chaud'],
            ] as const
          ).map(([key, label]) => (
            <label key={key}>
              <input type="color" value={heat[key]} onChange={(e) => set({ [key]: e.target.value })} />
              <span>{label}</span>
            </label>
          ))}
        </div>
        <p className="form-hint">Utilisé par les libellés et les conversations en couleur automatique, et par la barre de chaleur des listes.</p>
      </div>
    </SectionShell>
  );
}

// ───────────────────────────── Rubriques à venir ─────────────────────────────

const SOON: Record<Exclude<SettingsSection, 'display' | 'heat'>, { title: string; icon: IconName; text: string }> = {
  accounts: { title: 'Comptes', icon: 'at', text: "L'assistant d'ajout de compte (détection automatique, Gmail et fournisseurs courants) arrive à l'étape suivante." },
  rules: { title: 'Règles', icon: 'wand', text: "L'éditeur de règles (interlocuteurs, sujet et variantes, aperçu en direct) arrive à l'étape suivante." },
  notifications: { title: 'Priorités et notifications', icon: 'bell', text: 'Le réglage des notifications par priorité, des heures de silence et des surcharges par libellé arrive à l’étape suivante.' },
  interop: { title: 'Interopérabilité', icon: 'plug', text: 'Jetons d’API, webhooks et actions vers vos autres logiciels arrivent à l’étape suivante.' },
};

export function SettingsSoon({ section }: { section: Exclude<SettingsSection, 'display' | 'heat'> }) {
  const info = SOON[section];
  const accounts = useApp((s) => s.accounts);
  const overview = useApp((s) => s.overview);
  const now = useApp((s) => s.now);
  return (
    <SectionShell title={info.title}>
      {section === 'accounts' && accounts.length > 0 ? (
        <ul className="account-list">
          {accounts.map((a) => (
            <li key={a.id} style={colorVar(a.color)}>
              <span className="account-dot is-large" aria-hidden="true" />
              <span className="account-list-text">
                <strong>{a.label}</strong>
                <small>{a.email}</small>
                <small>
                  {a.status.state === 'syncing' ? 'Synchronisation en cours' : a.status.state === 'idle' ? `Relevé ${formatAgo(a.status.lastSyncAt, now)}` : (a.status.error ?? 'Hors ligne')}
                </small>
              </span>
              <span className="account-list-unread">{overview?.byAccount[a.id]?.unread ?? 0}</span>
            </li>
          ))}
        </ul>
      ) : null}
      <EmptyState icon={info.icon} title="Écran en préparation" text={info.text} />
    </SectionShell>
  );
}

/** Écran provisoire de « Créer une règle depuis ce message » : la règle proposée, son aperçu, création telle quelle. */
export function RuleEditorSoon({ messageId }: { messageId?: string }) {
  const client = useClient();
  const store = useStore();
  const nav = useNav();
  const labels = useApp((s) => s.labels);
  const [state, setState] = useState<{ status: 'loading' | 'ready' | 'error'; rule?: RuleInput; preview?: RulePreview; error?: string }>({ status: 'loading' });
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    if (!messageId) {
      setState({ status: 'ready' });
      return;
    }
    let cancelled = false;
    (async () => {
      const rule = await client.suggestRule(messageId);
      const preview = await client.previewRule({ conditions: rule.conditions });
      if (!cancelled) setState({ status: 'ready', rule, preview });
    })().catch((error: unknown) => !cancelled && setState({ status: 'error', error: errorMessage(error) }));
    return () => {
      cancelled = true;
    };
  }, [client, messageId]);

  const rule = state.rule;
  const targetLabel = rule?.target.kind === 'label' ? labels.find((l) => l.id === (rule.target.kind === 'label' ? rule.target.labelId : '')) : undefined;

  const create = async () => {
    if (!rule) return;
    setCreating(true);
    const created = await store.run(() => client.createRule({ ...rule, applyToExisting: true }));
    setCreating(false);
    if (!created) return;
    await store.refreshLabels();
    store.toast(`Règle « ${created.name} » créée et appliquée au courrier existant`, 'success');
    nav.back();
  };

  return (
    <SectionShell title="Nouvelle règle">
      {state.status === 'loading' ? <Spinner label="Analyse du message…" /> : null}
      {state.status === 'error' ? <ErrorState message={state.error ?? ''} /> : null}
      {state.status === 'ready' && rule ? (
        <div className="rule-draft">
          <h2 className="settings-title">Règle proposée</h2>
          <div className="settings-group">
            <dl>
              <dt>Nom</dt>
              <dd>{rule.name}</dd>
              {rule.conditions.participants ? (
                <>
                  <dt>Interlocuteurs (l'un d'eux)</dt>
                  <dd>{rule.conditions.participants.values.join(', ')}</dd>
                </>
              ) : null}
              {rule.conditions.subject ? (
                <>
                  <dt>Sujet et ses variantes</dt>
                  <dd>« {rule.conditions.subject.value} »</dd>
                </>
              ) : null}
              <dt>Destination</dt>
              <dd>{targetLabel ? `Libellé « ${targetLabel.name} »` : 'Cette conversation, alimentée en continu'}</dd>
            </dl>
          </div>
          {state.preview ? (
            <>
              <h2 className="settings-title">{plural(state.preview.matchCount, 'message correspond', 'messages correspondent')} déjà</h2>
              <ul className="rule-sample">
                {state.preview.sample.map((m) => (
                  <li key={m.id}>
                    <strong>{m.from.name ?? m.from.address}</strong>
                    <span>{m.subject}</span>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
          <div className="rule-actions">
            <button type="button" className="btn is-primary" disabled={creating} onClick={() => void create()}>
              Créer cette règle
            </button>
            <p className="form-hint">L'éditeur complet (conditions, cible, actions, aperçu en direct) arrive à l'étape suivante.</p>
          </div>
        </div>
      ) : null}
      {state.status === 'ready' && !rule ? <EmptyState icon="wand" title="Écran en préparation" text={SOON.rules.text} /> : null}
    </SectionShell>
  );
}

