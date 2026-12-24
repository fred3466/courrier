/** Coquille de l'application : navigation basse, tiroir, volets, messages éphémères, dialogues. */
import { useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import type { Id } from '@courrier/shared';
import { Icon } from './components/Icon';
import type { IconName } from './components/Icon';
import { EmptyState, ErrorState, IconButton, Spinner } from './components/ui';
import { colorVar } from './lib/color';
import { ShellContext, useApp, useNav, useStack, useStore } from './state/context';
import { useWide } from './state/hooks';
import { isListRoute, tabOf } from './state/nav';
import type { Route, SecondaryView, Tab } from './state/nav';
import { ComposeView } from './views/ComposeView';
import { ConversationView } from './views/ConversationView';
import { DraftsView } from './views/DraftsView';
import { LabelsView } from './views/LabelsView';
import { MailListView } from './views/MailListView';
import { RuleEditorSoon, SettingsDisplay, SettingsHeat, SettingsSoon, SettingsView } from './views/SettingsView';

const TABS: Array<{ id: Tab; icon: IconName; label: string }> = [
  { id: 'inbox', icon: 'inbox', label: 'Réception' },
  { id: 'labels', icon: 'tag', label: 'Libellés' },
  { id: 'drafts', icon: 'file', label: 'Brouillons' },
  { id: 'settings', icon: 'sliders', label: 'Réglages' },
];

const SECONDARY: Array<{ view: SecondaryView; icon: IconName; label: string }> = [
  { view: 'sent', icon: 'send', label: 'Envoyés' },
  { view: 'archive', icon: 'archive', label: 'Archives' },
  { view: 'unread', icon: 'mail', label: 'Non lus' },
  { view: 'flagged', icon: 'star', label: 'Suivis' },
  { view: 'all', icon: 'layers', label: 'Tout le courrier' },
  { view: 'trash', icon: 'trash', label: 'Corbeille' },
  { view: 'spam', icon: 'alert', label: 'Indésirables' },
];

const SECONDARY_TITLES = Object.fromEntries(SECONDARY.map((s) => [s.view, s.label])) as Record<SecondaryView, string>;

export function App() {
  const store = useStore();
  const phase = useApp((s) => s.phase);
  const error = useApp((s) => s.error);
  const display = useApp((s) => s.settings.display);
  const demo = useApp((s) => s.demo);

  useEffect(() => {
    void store.start();
    return () => store.dispose();
  }, [store]);

  // Thème et taille du texte : appliqués à la racine du document.
  useEffect(() => {
    const root = document.documentElement;
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      const dark = display.theme === 'dark' || (display.theme === 'system' && media.matches);
      root.dataset['theme'] = dark ? 'dark' : 'light';
      document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#10151b' : '#f3f4f6');
    };
    apply();
    media.addEventListener('change', apply);
    return () => media.removeEventListener('change', apply);
  }, [display.theme]);
  useEffect(() => {
    document.documentElement.style.setProperty('--font-scale', String(display.fontScale));
  }, [display.fontScale]);

  return (
    <div className="app">
      {demo ? (
        <p className="demo-banner" role="note">
          Démonstration — données fictives
        </p>
      ) : null}
      {phase === 'loading' ? (
        <div className="boot">
          <Spinner label="Ouverture de Courrier…" />
        </div>
      ) : phase === 'error' ? (
        <div className="boot">
          <ErrorState message={error ?? ''} onRetry={() => void store.start()} />
        </div>
      ) : phase === 'auth' ? (
        <AuthGate />
      ) : (
        <Workspace />
      )}
      <Toasts />
      <ConfirmDialog />
    </div>
  );
}

function renderRoute(route: Route, context: { activeConversationId?: Id; activeSection?: Route }): JSX.Element {
  switch (route.name) {
    case 'inbox':
      return <MailListView key="inbox" view="inbox" title="Réception" root activeConversationId={context.activeConversationId} />;
    case 'list':
      return <MailListView key={route.view} view={route.view} title={SECONDARY_TITLES[route.view]} root activeConversationId={context.activeConversationId} />;
    case 'labels':
      return <LabelsView />;
    case 'label':
      return <LabelRoute key={route.id} id={route.id} activeConversationId={context.activeConversationId} />;
    case 'drafts':
      return <DraftsView />;
    case 'settings':
      return <SettingsView active={context.activeSection?.name === 'settings-section' ? context.activeSection.section : undefined} />;
    case 'settings-section':
      if (route.section === 'display') return <SettingsDisplay />;
      if (route.section === 'heat') return <SettingsHeat />;
      return <SettingsSoon key={route.section} section={route.section} />;
    case 'conversation':
      return <ConversationView key={route.id} id={route.id} focusMessageId={route.messageId} />;
    case 'compose':
      return <ComposeView key={route.key} draftId={route.draftId} mode={route.mode} relatedMessageId={route.relatedMessageId} />;
    case 'rule-editor':
      return <RuleEditorSoon key={route.messageId ?? 'new'} messageId={route.messageId} />;
  }
}

/** Détail d'un libellé : ses conversations, dans la même liste que la réception. L'ouverture compte comme une consultation. */
function LabelRoute({ id, activeConversationId }: { id: Id; activeConversationId?: Id }) {
  const store = useStore();
  const nav = useNav();
  const label = useApp((s) => s.labels.find((l) => l.id === id));
  useEffect(() => {
    store.client.recordLabelView(id).catch(() => {});
  }, [store, id]);
  if (!label) {
    return (
      <section className="view">
        <header className="topbar">
          <IconButton icon="back" label="Retour" onClick={() => nav.back()} />
        </header>
        <EmptyState icon="tag" title="Ce libellé n'existe plus" />
      </section>
    );
  }
  return <MailListView view={`label:${id}`} title={label.name} label={label} activeConversationId={activeConversationId} />;
}

function Workspace() {
  const store = useStore();
  const nav = useNav();
  const stack = useStack();
  const wide = useWide();
  const overview = useApp((s) => s.overview);
  const [drawer, setDrawer] = useState(false);

  useEffect(() => {
    store.openConversation = (id) => nav.go({ name: 'conversation', id });
  }, [store, nav]);

  const top = stack[stack.length - 1] ?? { name: 'inbox' };
  const tab = tabOf(stack);
  const shell = useMemo(() => ({ wide, openDrawer: () => setDrawer(true) }), [wide]);

  const goTab = (id: Tab) => nav.reset({ name: id });
  const badge = (id: Tab): number => (id === 'inbox' ? (overview?.inboxUnread ?? 0) : id === 'drafts' ? (overview?.draftCount ?? 0) : 0);

  let content: JSX.Element;
  if (wide) {
    const listRoute = [...stack].reverse().find(isListRoute) ?? { name: 'inbox' as const };
    const detail = isListRoute(top) ? null : top;
    const activeConversationId = detail?.name === 'conversation' ? detail.id : undefined;
    content = (
      <div className="panes">
        <nav className="rail" aria-label="Navigation principale">
          <IconButton icon="menu" label="Menu : comptes et autres vues" onClick={() => setDrawer(true)} />
          <button type="button" className="rail-compose" onClick={() => nav.compose()} aria-label="Écrire">
            <Icon name="compose" />
          </button>
          {TABS.map((t) => (
            <button key={t.id} type="button" className={`rail-item${tab === t.id ? ' is-on' : ''}`} aria-current={tab === t.id ? 'page' : undefined} onClick={() => goTab(t.id)}>
              <Icon name={t.icon} />
              <span>{t.label}</span>
              {badge(t.id) > 0 ? <span className="nav-badge">{badge(t.id)}</span> : null}
            </button>
          ))}
        </nav>
        <div className="pane pane-list">{renderRoute(listRoute, { activeConversationId, activeSection: detail ?? undefined })}</div>
        <div className="pane pane-detail">
          {detail ? (
            renderRoute(detail, {})
          ) : (
            <div className="pane-empty">
              <EmptyState
                icon={listRoute.name === 'settings' ? 'sliders' : 'mailOpen'}
                title={listRoute.name === 'settings' ? 'Choisissez une rubrique' : 'Aucune conversation ouverte'}
                text={listRoute.name === 'settings' ? undefined : 'Choisissez une conversation dans la liste pour la lire ici.'}
              />
            </div>
          )}
        </div>
      </div>
    );
  } else {
    const showNav = isListRoute(top);
    const showFab = showNav && top.name !== 'settings';
    content = (
      <>
        <div className="pane pane-single">{renderRoute(top, {})}</div>
        {showFab ? (
          <button type="button" className="fab" onClick={() => nav.compose()} aria-label="Écrire un message">
            <Icon name="compose" size={24} />
          </button>
        ) : null}
        {showNav ? (
          <nav className="bottom-nav" aria-label="Navigation principale">
            {TABS.map((t) => (
              <button key={t.id} type="button" className={tab === t.id ? 'is-on' : ''} aria-current={tab === t.id ? 'page' : undefined} onClick={() => goTab(t.id)}>
                <span className="nav-icon">
                  <Icon name={t.icon} size={22} />
                  {badge(t.id) > 0 ? <span className="nav-badge">{badge(t.id)}</span> : null}
                </span>
                <span>{t.label}</span>
              </button>
            ))}
          </nav>
        ) : null}
      </>
    );
  }

  return (
    <ShellContext.Provider value={shell}>
      <div className={`workspace${wide ? ' is-wide' : ''}`}>{content}</div>
      {drawer ? <Drawer onClose={() => setDrawer(false)} current={stack[0]} /> : null}
    </ShellContext.Provider>
  );
}

/** Tiroir : comptes (filtre de la réception) et vues secondaires — Envoyés, Archives… */
function Drawer({ onClose, current }: { onClose: () => void; current: Route | undefined }) {
  const store = useStore();
  const nav = useNav();
  const accounts = useApp((s) => s.accounts);
  const overview = useApp((s) => s.overview);
  const accountFilter = useApp((s) => s.accountFilter);
  const auth = useApp((s) => s.auth);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const pickAccount = (id: Id | null) => {
    store.setAccountFilter(id);
    nav.reset({ name: 'inbox' });
    onClose();
  };

  return (
    <div className="drawer-layer" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <aside className="drawer" aria-label="Comptes et autres vues">
        <header className="drawer-head">
          <strong>Courrier</strong>
          <IconButton icon="close" label="Fermer le menu" onClick={onClose} />
        </header>
        <div className="drawer-scroll">
          <h2>Comptes</h2>
          <ul>
            <li>
              <button type="button" className={current?.name === 'inbox' && accountFilter === null ? 'is-on' : ''} onClick={() => pickAccount(null)}>
                <Icon name="inbox" />
                <span className="drawer-text">
                  <strong>Tous les comptes</strong>
                </span>
                <span className="drawer-count">{overview?.inboxUnread || ''}</span>
              </button>
            </li>
            {accounts.map((a) => (
              <li key={a.id}>
                <button type="button" className={current?.name === 'inbox' && accountFilter === a.id ? 'is-on' : ''} style={colorVar(a.color)} onClick={() => pickAccount(a.id)}>
                  <span className="account-dot is-large" aria-hidden="true" />
                  <span className="drawer-text">
                    <strong>{a.label}</strong>
                    <small>{a.email}</small>
                  </span>
                  <span className="drawer-count">{overview?.byAccount[a.id]?.unread || ''}</span>
                </button>
              </li>
            ))}
          </ul>
          <h2>Autres vues</h2>
          <ul>
            {SECONDARY.map((s) => (
              <li key={s.view}>
                <button
                  type="button"
                  className={current?.name === 'list' && current.view === s.view ? 'is-on' : ''}
                  onClick={() => {
                    nav.reset({ name: 'list', view: s.view });
                    onClose();
                  }}
                >
                  <Icon name={s.icon} />
                  <span className="drawer-text">
                    <strong>{s.label}</strong>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
        <footer className="drawer-foot">Courrier {auth?.version ?? ''}</footer>
      </aside>
    </div>
  );
}

function Toasts() {
  const store = useStore();
  const toasts = useApp((s) => s.toasts);
  if (toasts.length === 0) return null;
  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast is-${t.tone}`}>
          <span>{t.message}</span>
          {t.action ? (
            <button
              type="button"
              onClick={() => {
                t.action?.run();
                store.dismissToast(t.id);
              }}
            >
              {t.action.label}
            </button>
          ) : null}
          <button type="button" className="toast-close" aria-label="Fermer" onClick={() => store.dismissToast(t.id)}>
            <Icon name="close" size={16} />
          </button>
        </div>
      ))}
    </div>
  );
}

/** Confirmation intégrée (remplace window.confirm). */
function ConfirmDialog() {
  const store = useStore();
  const request = useApp((s) => s.confirm);
  useEffect(() => {
    if (!request) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && store.answerConfirm(false);
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [request, store]);
  if (!request) return null;
  return (
    <div className="dialog-layer" onMouseDown={(e) => e.target === e.currentTarget && store.answerConfirm(false)}>
      <div className="dialog" role="alertdialog" aria-modal="true" aria-labelledby="confirm-title">
        <h2 id="confirm-title">{request.title}</h2>
        {request.message ? <p>{request.message}</p> : null}
        <div className="dialog-actions">
          <button type="button" className="btn is-quiet" onClick={() => store.answerConfirm(false)}>
            {request.cancelLabel ?? 'Annuler'}
          </button>
          <button type="button" className={`btn is-primary${request.danger ? ' is-danger' : ''}`} autoFocus onClick={() => store.answerConfirm(true)}>
            {request.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Connexion : écran provisoire, complété en phase 5. */
function AuthGate() {
  const store = useStore();
  const auth = useApp((s) => s.auth);
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const setup = auth?.setupRequired ?? false;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (setup && password.length < 8) {
      setError('Choisissez un mot de passe de 8 caractères au moins.');
      return;
    }
    setBusy(true);
    setError(await store.authenticate(password));
    setBusy(false);
  };
  return (
    <form className="auth" onSubmit={(e) => void submit(e)}>
      <h1>Courrier</h1>
      <p>{setup ? "Premier lancement : choisissez le mot de passe d'accès à cette instance." : "Entrez le mot de passe d'accès."}</p>
      <label className="input-row">
        <span>Mot de passe</span>
        <input type="password" autoComplete={setup ? 'new-password' : 'current-password'} value={password} onChange={(e) => setPassword(e.target.value)} autoFocus />
      </label>
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}
      <button type="submit" className="btn is-primary" disabled={busy || !password}>
        {setup ? 'Définir le mot de passe' : 'Se connecter'}
      </button>
    </form>
  );
}
