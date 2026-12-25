/** Réglages : sommaire, puis Chaleur avec aperçu en direct. Les autres rubriques ont leur propre fichier. */
import { DEFAULT_SETTINGS, heatColor } from '@courrier/shared';
import type { HeatSettings, Priority } from '@courrier/shared';
import { DemoClient } from '../api/demo';
import { Icon } from '../components/Icon';
import type { IconName } from '../components/Icon';
import { Field, IconButton } from '../components/ui';
import { colorVar } from '../lib/color';
import { plural } from '../lib/format';
import { explainHeat } from '../lib/heat-explain';
import type { HeatPartKey } from '../lib/heat-explain';
import { useApp, useNav, useShell, useStore } from '../state/context';
import type { SettingsSection } from '../state/nav';
import { SectionShell } from './SectionShell';

const SECTIONS: Array<{ id: SettingsSection; icon: IconName; title: string; text: string}> = [
  { id: 'display', icon: 'layers', title: 'Affichage', text: 'Préréglages, contenu et couleurs des lignes, balayages' },
  { id: 'heat', icon: 'flame', title: 'Chaleur et couleurs', text: 'Ce qui fait monter une conversation, et à quelle vitesse elle refroidit' },
  { id: 'accounts', icon: 'at', title: 'Comptes', text: 'Ajouter, modifier, synchroniser' },
  { id: 'rules', icon: 'wand', title: 'Règles', text: 'Alimenter seuls les libellés et les conversations' },
  { id: 'notifications', icon: 'bell', title: 'Priorités et notifications', text: 'Qui a le droit de vous déranger, et quand' },
  { id: 'interop', icon: 'plug', title: 'Interopérabilité', text: 'Jetons, webhooks, actions vers vos autres logiciels' },
];

export function SettingsView({ active }: { active?: SettingsSection }) {
  const nav = useNav();
  const shell = useShell();
  const auth = useApp((s) => s.auth);
  const demo = useApp((s) => s.demo);
  const accounts = useApp((s) => s.accounts);
  const store = useStore();
  const { client } = store;
  // Après une déconnexion, on repart de la réception et non du dernier écran ouvert.
  const logout = () => void store.logout().then(() => nav.reset({ name: 'inbox' }));
  // Démonstration : rejoue l'installation depuis une instance vide.
  const replay =
    client instanceof DemoClient
      ? () => {
          client.simulateFirstRun();
          logout();
        }
      : null;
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
                <Icon name="chevronRight" size={18} />
              </button>
            </li>
          ))}
        </ul>
        <div className="settings-actions">
          <button type="button" className="btn" onClick={logout}>
            Se déconnecter
          </button>
          {replay ? (
            <button type="button" className="btn is-quiet" onClick={replay}>
              Revoir le premier lancement
            </button>
          ) : null}
        </div>
        <p className="settings-foot">
          Courrier {auth?.version ?? ''}
          {demo ? ' : démonstration, données fictives' : ''}
        </p>
      </div>
    </section>
  );
}

const resetButton = (onReset: () => void) => (
  <button type="button" className="btn is-quiet is-small" onClick={onReset}>
    Réinitialiser
  </button>
);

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
    <SectionShell title="Chaleur et couleurs" action={resetButton(() => store.setHeat(DEFAULT_SETTINGS.heat))}>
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
