/** Interopérabilité : jetons d'API, webhooks sortants et boutons d'action vers les autres logiciels de la suite. */
import { useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { PRIORITY_NAMES } from '@courrier/shared';
import type { ApiToken, ExternalAction, Priority, Webhook, WebhookEvent } from '@courrier/shared';
import { errorMessage } from '../api/errors';
import { Icon } from '../components/Icon';
import { IconButton, Segmented, Sheet, Spinner, Switch } from '../components/ui';
import { colorVar } from '../lib/color';
import { copyText } from '../lib/clipboard';
import { formatAgo } from '../lib/format';
import { useApp, useClient, useStore } from '../state/context';
import { useLoaded } from '../state/hooks';
import { SectionShell } from './SectionShell';

const EVENT_NAMES: Record<WebhookEvent, string> = {
  'message.received': 'Message reçu',
  'message.sent': 'Message envoyé',
  'conversation.updated': 'Conversation modifiée',
  'conversation.label_added': 'Libellé ajouté',
  'conversation.priority_changed': 'Priorité changée',
  'label.updated': 'Libellé modifié',
};
const EVENTS = Object.keys(EVENT_NAMES) as WebhookEvent[];

const isHttpUrl = (value: string): boolean => {
  try {
    return ['http:', 'https:'].includes(new URL(value).protocol);
  } catch {
    return false;
  }
};

function Listing<T extends { id: string }>(props: { title: string; intro: string; add: string; onAdd: () => void; loaded: { data: T[] | null; status: string; error: string | null; reload: () => void }; row: (item: T) => ReactNode }) {
  const { loaded } = props;
  return (
    <>
      <h2 className="settings-title">{props.title}</h2>
      <p className="settings-intro">{props.intro}</p>
      <div className="settings-group">
        {loaded.status === 'loading' ? <Spinner /> : null}
        {loaded.status === 'error' ? (
          <p className="form-hint" role="alert">
            {loaded.error}{' '}
            <button type="button" className="link-btn" onClick={loaded.reload}>
              Réessayer
            </button>
          </p>
        ) : null}
        {(loaded.data ?? []).map(props.row)}
        {loaded.status === 'ready' ? (
          <button type="button" className="add-row" onClick={props.onAdd}>
            <Icon name="plus" size={18} />
            {props.add}
          </button>
        ) : null}
      </div>
    </>
  );
}

export function InteropView() {
  const client = useClient();
  const store = useStore();
  const now = useApp((s) => s.now);
  const tokens = useLoaded<ApiToken[]>('tokens', () => client.listTokens(), 0);
  const webhooks = useLoaded<Webhook[]>('webhooks', () => client.listWebhooks(), 0);
  const actions = useLoaded<ExternalAction[]>('actions', () => client.listExternalActions(), 0);
  const [sheet, setSheet] = useState<null | { kind: 'token' } | { kind: 'webhook'; item?: Webhook } | { kind: 'action'; item?: ExternalAction }>(null);
  const close = () => setSheet(null);

  const revoke = async (token: ApiToken) => {
    const ok = await store.confirm({ title: `Révoquer « ${token.name} » ?`, message: "Le logiciel qui l'utilise perd aussitôt l'accès à votre courrier.", confirmLabel: 'Révoquer', danger: true });
    if (ok && (await store.attempt(() => client.deleteToken(token.id), 'Jeton révoqué'))) tokens.reload();
  };

  return (
    <SectionShell title="Interopérabilité">
      <Listing
        title="Jetons d'accès"
        intro="Un jeton donne à un autre logiciel l'accès à l'API de Courrier."
        add="Créer un jeton"
        onAdd={() => setSheet({ kind: 'token' })}
        loaded={tokens}
        row={(t) => (
          <div key={t.id} className="line">
            <span className="line-text">
              <strong>{t.name}</strong>
              <small>
                {t.scopes.includes('write') ? 'Lecture et écriture' : 'Lecture seule'}, {t.lastUsedAt ? `utilisé ${formatAgo(t.lastUsedAt, now)}` : 'jamais utilisé'}
              </small>
            </span>
            <IconButton icon="trash" label={`Révoquer ${t.name}`} onClick={() => void revoke(t)} />
          </div>
        )}
      />
      <Listing
        title="Webhooks"
        intro="Courrier prévient une adresse de votre choix dès qu'un événement se produit."
        add="Ajouter un webhook"
        onAdd={() => setSheet({ kind: 'webhook' })}
        loaded={webhooks}
        row={(w) => (
          <button key={w.id} type="button" className="line" onClick={() => setSheet({ kind: 'webhook', item: w })}>
            <span className={`state-dot${!w.enabled ? ' is-off' : w.lastStatus && !w.lastStatus.ok ? ' is-bad' : w.lastStatus ? ' is-ok' : ''}`} aria-hidden="true" />
            <span className="line-text">
              <strong>{w.name}</strong>
              <small>{w.url.replace(/^https?:\/\//, '')}</small>
              <small className={w.lastStatus && !w.lastStatus.ok ? 'is-bad' : ''}>{webhookState(w, now)}</small>
            </span>
            <Icon name="chevronRight" size={18} />
          </button>
        )}
      />
      <Listing
        title="Actions dans les conversations"
        intro="Un bouton qui envoie la conversation ouverte à un autre logiciel, et garde le lien vers ce qu'il a créé."
        add="Ajouter une action"
        onAdd={() => setSheet({ kind: 'action' })}
        loaded={actions}
        row={(a) => (
          <button key={a.id} type="button" className="line" onClick={() => setSheet({ kind: 'action', item: a })}>
            <span className={`state-dot${a.enabled ? ' is-ok' : ' is-off'}`} aria-hidden="true" />
            <span className="line-text">
              <strong>{a.name}</strong>
              <small>{a.url.replace(/^https?:\/\//, '')}</small>
            </span>
            <Icon name="chevronRight" size={18} />
          </button>
        )}
      />
      {sheet?.kind === 'token' ? <TokenSheet onClose={close} onCreated={tokens.reload} /> : null}
      {sheet?.kind === 'webhook' ? <WebhookSheet item={sheet.item} onClose={close} onChanged={webhooks.reload} /> : null}
      {sheet?.kind === 'action' ? <ActionSheet item={sheet.item} onClose={close} onChanged={actions.reload} /> : null}
    </SectionShell>
  );
}

function webhookState(w: Webhook, now: number): string {
  if (!w.enabled) return 'Désactivé';
  if (!w.lastStatus) return 'Jamais appelé';
  const when = formatAgo(w.lastStatus.at, now);
  return w.lastStatus.ok ? `Dernier appel réussi ${when}` : `Échec ${when} : ${w.lastStatus.error ?? `réponse ${w.lastStatus.status ?? 'inconnue'}`}`;
}

function TokenSheet({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
  const client = useClient();
  const store = useStore();
  const [name, setName] = useState('');
  const [scope, setScope] = useState<'read' | 'write'>('read');
  const [created, setCreated] = useState<ApiToken | null>(null);
  const [busy, setBusy] = useState(false);

  const create = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!name.trim() || busy) return;
    setBusy(true);
    const token = await store.run(() => client.createToken({ name: name.trim(), scopes: scope === 'write' ? ['read', 'write'] : ['read'] }));
    setBusy(false);
    if (!token) return;
    setCreated(token);
    onCreated();
  };

  if (created?.token) {
    const secret = created.token;
    return (
      <Sheet
        title="Copiez ce jeton maintenant"
        onClose={onClose}
        footer={
          <>
            <button type="button" className="btn is-quiet" onClick={onClose}>
              J'ai copié le jeton
            </button>
            <span className="spacer" />
            <button type="button" className="btn is-primary" onClick={() => void copyText(secret).then((ok) => store.toast(ok ? 'Jeton copié' : 'Copie refusée par le navigateur : sélectionnez le jeton à la main.', ok ? 'success' : 'error'))}>
              Copier
            </button>
          </>
        }
      >
        <div className="form">
          <p>Il ne sera plus jamais affiché. Perdu, il faudra en créer un autre.</p>
          <output className="secret">{secret}</output>
          <p className="form-hint">
            À envoyer dans l'en-tête <code>Authorization: Bearer …</code> de chaque requête vers <code>/api/v1</code>.
          </p>
        </div>
      </Sheet>
    );
  }
  return (
    <Sheet
      title="Nouveau jeton"
      onClose={onClose}
      footer={
        <>
          <span className="spacer" />
          <button type="button" className="btn is-primary" disabled={!name.trim() || busy} onClick={() => void create()}>
            Créer le jeton
          </button>
        </>
      }
    >
      <form className="form" onSubmit={(e) => void create(e)}>
        <label className="input-row">
          <span>Logiciel qui l'utilisera</span>
          <input type="text" autoFocus value={name} maxLength={60} placeholder="Gestion de projets" onChange={(e) => setName(e.target.value)} />
        </label>
        <Segmented
          label="Droits"
          value={scope}
          options={[
            { value: 'read', label: 'Lecture seule' },
            { value: 'write', label: 'Lecture et écriture' },
          ]}
          onChange={setScope}
        />
        <p className="form-hint">{scope === 'read' ? 'Peut lire tout votre courrier, sans rien changer.' : 'Peut lire, classer, supprimer et envoyer du courrier en votre nom.'}</p>
      </form>
    </Sheet>
  );
}

function WebhookSheet({ item, onClose, onChanged }: { item?: Webhook; onClose: () => void; onChanged: () => void }) {
  const client = useClient();
  const store = useStore();
  const labels = useApp((s) => s.labels);
  const now = useApp((s) => s.now);
  const [name, setName] = useState(item?.name ?? '');
  const [url, setUrl] = useState(item?.url ?? '');
  const [events, setEvents] = useState<WebhookEvent[]>(item?.events ?? ['message.received']);
  const [enabled, setEnabled] = useState(item?.enabled ?? true);
  const [labelIds, setLabelIds] = useState<string[]>(item?.labelIds ?? []);
  const [minPriority, setMinPriority] = useState<Priority>(item?.minPriority ?? 0);
  const [secret, setSecret] = useState('');
  const [dropSecret, setDropSecret] = useState(false);
  const [last, setLast] = useState(item?.lastStatus);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    if (!isHttpUrl(url.trim())) return setError('Écrivez une adresse complète, comme https://projets.exemple.fr/courrier.');
    if (events.length === 0) return setError('Choisissez au moins un événement.');
    setBusy(true);
    setError(null);
    const input = { name: name.trim() || new URL(url.trim()).hostname, url: url.trim(), events, enabled, labelIds, minPriority, ...(secret ? { secret } : dropSecret ? { secret: '' } : {}) };
    try {
      await (item ? client.updateWebhook(item.id, input) : client.createWebhook(input));
      store.toast(item ? 'Webhook enregistré' : 'Webhook ajouté', 'success');
      onChanged();
      onClose();
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };
  const test = async () => {
    if (!item) return;
    setBusy(true);
    const result = await store.run(() => client.testWebhook(item.id));
    setBusy(false);
    if (result) setLast({ at: new Date().toISOString(), ...result });
    onChanged();
  };
  const remove = async () => {
    if (!item || !(await store.confirm({ title: `Supprimer « ${item.name} » ?`, message: 'Cette adresse ne sera plus prévenue.', confirmLabel: 'Supprimer', danger: true }))) return;
    if (!(await store.attempt(() => client.deleteWebhook(item.id), 'Webhook supprimé'))) return;
    onChanged();
    onClose();
  };

  return (
    <Sheet
      title={item ? 'Webhook' : 'Nouveau webhook'}
      onClose={onClose}
      tall
      footer={
        <>
          {item ? (
            <button type="button" className="btn is-quiet is-danger" onClick={() => void remove()}>
              Supprimer
            </button>
          ) : null}
          <span className="spacer" />
          <button type="button" className="btn is-primary" disabled={busy} onClick={() => void save()}>
            {item ? 'Enregistrer' : 'Ajouter'}
          </button>
        </>
      }
    >
      <div className="form">
        <label className="input-row">
          <span>Adresse à prévenir</span>
          <input type="url" inputMode="url" autoCapitalize="off" spellCheck={false} value={url} placeholder="https://projets.exemple.fr/courrier" onChange={(e) => setUrl(e.target.value)} />
        </label>
        <label className="input-row">
          <span>Nom</span>
          <input type="text" value={name} maxLength={60} placeholder="Gestion de projets" onChange={(e) => setName(e.target.value)} />
        </label>
        <div className="input-row">
          <span>Prévenir quand</span>
          <div className="toggles" role="group" aria-label="Événements">
            {EVENTS.map((ev) => {
              const on = events.includes(ev);
              return (
                <button key={ev} type="button" aria-pressed={on} className={on ? 'is-on' : ''} onClick={() => setEvents(on ? events.filter((x) => x !== ev) : [...events, ev])}>
                  {on ? <Icon name="check" size={15} /> : null}
                  {EVENT_NAMES[ev]}
                </button>
              );
            })}
          </div>
        </div>
        {labels.length > 0 ? (
          <div className="input-row">
            <span>Seulement pour ces libellés {labelIds.length === 0 ? '(tous)' : ''}</span>
            <div className="toggles" role="group" aria-label="Libellés">
              {labels.map((l) => {
                const on = labelIds.includes(l.id);
                return (
                  <button key={l.id} type="button" aria-pressed={on} className={on ? 'is-on' : ''} style={colorVar(l.effectiveColor)} onClick={() => setLabelIds(on ? labelIds.filter((x) => x !== l.id) : [...labelIds, l.id])}>
                    <span className="account-dot" aria-hidden="true" />
                    {l.name}
                  </button>
                );
              })}
            </div>
          </div>
        ) : null}
        <label className="select-row">
          <span>À partir de la priorité</span>
          <select value={minPriority} onChange={(e) => setMinPriority(Number(e.target.value) as Priority)}>
            {([0, 1, 2, 3, 4] as Priority[]).map((p) => (
              <option key={p} value={p}>
                {p === 0 ? 'Toutes' : PRIORITY_NAMES[p]}
              </option>
            ))}
          </select>
        </label>
        <label className="input-row">
          <span>Clé de signature (facultative)</span>
          <input type="text" autoCapitalize="off" autoComplete="off" spellCheck={false} value={secret} placeholder={item?.hasSecret ? 'Une clé est enregistrée ; écrivez pour la remplacer' : ''} onChange={(e) => setSecret(e.target.value)} />
        </label>
        {item?.hasSecret ? <Switch label="Retirer la clé enregistrée" checked={dropSecret} onChange={setDropSecret} /> : null}
        <p className="form-hint">
          Elle permet au destinataire de vérifier que l'appel vient bien de Courrier (en-tête <code>X-Courrier-Signature</code>).
        </p>
        <Switch label="Actif" checked={enabled} onChange={setEnabled} />
        {item ? (
          <div className="test-row">
            <button type="button" className="btn is-small" disabled={busy} onClick={() => void test()}>
              Envoyer un essai
            </button>
            <small className={last && !last.ok ? 'is-bad' : ''}>{webhookState({ ...item, enabled: true, lastStatus: last }, now)}</small>
          </div>
        ) : null}
        {error ? (
          <p className="form-error" role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </Sheet>
  );
}

function ActionSheet({ item, onClose, onChanged }: { item?: ExternalAction; onClose: () => void; onChanged: () => void }) {
  const client = useClient();
  const store = useStore();
  const [name, setName] = useState(item?.name ?? '');
  const [app, setApp] = useState(item?.app ?? '');
  const [url, setUrl] = useState(item?.url ?? '');
  const [enabled, setEnabled] = useState(item?.enabled ?? true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    if (!name.trim()) return setError('Écrivez le texte du bouton.');
    if (!isHttpUrl(url.trim())) return setError('Écrivez une adresse complète, comme https://projets.exemple.fr/taches.');
    setBusy(true);
    setError(null);
    const input = { name: name.trim(), app: app.trim() || new URL(url.trim()).hostname, url: url.trim(), enabled };
    try {
      await (item ? client.updateExternalAction(item.id, input) : client.createExternalAction(input));
      store.toast(item ? 'Action enregistrée' : 'Action ajoutée aux conversations', 'success');
      onChanged();
      onClose();
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };
  const remove = async () => {
    if (!item || !(await store.confirm({ title: `Supprimer « ${item.name} » ?`, message: 'Le bouton disparaît des conversations. Les liens déjà créés restent.', confirmLabel: 'Supprimer', danger: true }))) return;
    if (!(await store.attempt(() => client.deleteExternalAction(item.id), 'Action supprimée'))) return;
    onChanged();
    onClose();
  };

  return (
    <Sheet
      title={item ? 'Action' : 'Nouvelle action'}
      onClose={onClose}
      footer={
        <>
          {item ? (
            <button type="button" className="btn is-quiet is-danger" onClick={() => void remove()}>
              Supprimer
            </button>
          ) : null}
          <span className="spacer" />
          <button type="button" className="btn is-primary" disabled={busy} onClick={() => void save()}>
            {item ? 'Enregistrer' : 'Ajouter'}
          </button>
        </>
      }
    >
      <div className="form">
        <label className="input-row">
          <span>Texte du bouton</span>
          <input type="text" value={name} maxLength={40} placeholder="Créer une tâche" onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="input-row">
          <span>Logiciel</span>
          <input type="text" value={app} maxLength={40} placeholder="projets" autoCapitalize="off" onChange={(e) => setApp(e.target.value)} />
        </label>
        <label className="input-row">
          <span>Adresse appelée</span>
          <input type="url" inputMode="url" autoCapitalize="off" spellCheck={false} value={url} placeholder="https://projets.exemple.fr/taches" onChange={(e) => setUrl(e.target.value)} />
        </label>
        <p className="form-hint">Courrier lui envoie la conversation. S'il répond avec un lien, celui-ci s'attache à la conversation.</p>
        <Switch label="Afficher le bouton" checked={enabled} onChange={setEnabled} />
        {error ? (
          <p className="form-error" role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </Sheet>
  );
}
