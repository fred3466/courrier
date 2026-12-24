/** Comptes : état de chacun, puis fiche complète (identité, signature, connexion, dossiers, suppression). */
import { useState } from 'react';
import type { Account, AccountStatus, AccountUpdate, Folder, FolderRole } from '@courrier/shared';
import { errorMessage } from '../api/errors';
import { Icon } from '../components/Icon';
import { ServerFields } from '../components/ServerFields';
import { EmptyState, ErrorState, Field, IconButton, Segmented, Spinner, Swatches, Switch } from '../components/ui';
import { HISTORY_OPTIONS, cleanPassword, formProblem } from '../lib/account-form';
import type { ServerForm } from '../lib/account-form';
import { colorVar } from '../lib/color';
import { formatAgo, plural } from '../lib/format';
import { useApp, useClient, useNav, useStore } from '../state/context';
import { useLoaded } from '../state/hooks';
import { PasswordField } from './AccessView';
import { SectionShell } from './SectionShell';

export function accountStatusText(status: AccountStatus, now: number): { text: string; bad: boolean } {
  switch (status.state) {
    case 'syncing':
      return { text: status.progress ? `Synchronisation : ${status.progress.done} sur ${status.progress.total}` : 'Synchronisation en cours', bad: false };
    case 'idle':
      return { text: `Relevé ${formatAgo(status.lastSyncAt, now)}`, bad: false };
    case 'disabled':
      return { text: 'Désactivé : ni relevé ni envoi', bad: false };
    case 'auth-error':
      return { text: status.error ?? 'Mot de passe refusé', bad: true };
    case 'offline':
      return { text: status.error ?? 'Serveur injoignable, nouvel essai automatique', bad: true };
    case 'error':
      return { text: status.error ?? 'Erreur de synchronisation', bad: true };
  }
}

export function AccountsView() {
  const nav = useNav();
  const accounts = useApp((s) => s.accounts);
  const overview = useApp((s) => s.overview);
  const now = useApp((s) => s.now);
  return (
    <SectionShell title="Comptes" action={<IconButton icon="plus" label="Ajouter un compte" onClick={() => nav.go({ name: 'account-add' })} />}>
      {accounts.length === 0 ? (
        <EmptyState icon="at" title="Aucun compte" text="Ajoutez une première adresse : Courrier trouve seul ses serveurs." action={{ label: 'Ajouter un compte', run: () => nav.go({ name: 'account-add' }) }} />
      ) : (
        <>
          <ul className="item-list">
            {accounts.map((a) => {
              const status = accountStatusText(a.status, now);
              return (
                <li key={a.id} style={colorVar(a.color)}>
                  <button type="button" className="item" onClick={() => nav.go({ name: 'account', id: a.id })}>
                    <span className="item-tile">{overview?.byAccount[a.id]?.unread || ''}</span>
                    <span className="item-text">
                      <strong>{a.label}</strong>
                      <small>{a.email}</small>
                      <small className={status.bad ? 'is-bad' : ''}>{status.text}</small>
                    </span>
                    <Icon name="chevronRight" size={18} />
                  </button>
                </li>
              );
            })}
          </ul>
          <button type="button" className="btn add-btn" onClick={() => nav.go({ name: 'account-add' })}>
            <Icon name="plus" size={18} />
            Ajouter un compte
          </button>
        </>
      )}
    </SectionShell>
  );
}

const ROLE_NAMES: Record<FolderRole, string> = {
  inbox: 'Réception',
  sent: 'Envoyés',
  drafts: 'Brouillons',
  trash: 'Corbeille',
  spam: 'Indésirables',
  archive: 'Archives',
  all: 'Tous les messages',
  other: 'Dossier ordinaire',
};

export function AccountView({ id }: { id: string }) {
  const nav = useNav();
  const account = useApp((s) => s.accounts.find((a) => a.id === id));
  if (!account) {
    return (
      <SectionShell title="Compte">
        <EmptyState icon="at" title="Ce compte n'existe plus" action={{ label: 'Voir les comptes', run: () => nav.back() }} />
      </SectionShell>
    );
  }
  return <AccountEditor account={account} />;
}

function AccountEditor({ account: a }: { account: Account }) {
  const client = useClient();
  const store = useStore();
  const nav = useNav();
  const now = useApp((s) => s.now);
  const [label, setLabel] = useState(a.label);
  const [displayName, setDisplayName] = useState(a.displayName);
  const [signature, setSignature] = useState(a.signature ?? '');
  const [color, setColor] = useState(a.color);
  const [days, setDays] = useState(a.syncDays);
  const [servers, setServers] = useState<ServerForm>({ imap: a.imap, smtp: a.smtp, username: a.username });
  const [password, setPassword] = useState('');
  const [advanced, setAdvanced] = useState(a.status.state === 'auth-error');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const initialServers = JSON.stringify({ imap: a.imap, smtp: a.smtp, username: a.username });
  const patch: AccountUpdate = {
    ...(label.trim() !== a.label && label.trim() ? { label: label.trim() } : {}),
    ...(displayName.trim() !== a.displayName && displayName.trim() ? { displayName: displayName.trim() } : {}),
    ...(signature !== (a.signature ?? '') ? { signature } : {}),
    ...(color !== a.color ? { color } : {}),
    ...(days !== a.syncDays ? { syncDays: days } : {}),
    ...(JSON.stringify(servers) !== initialServers ? servers : {}),
    ...(password ? { password: cleanPassword(password, a.authKind) } : {}),
  };
  const dirty = Object.keys(patch).length > 0;
  const status = accountStatusText(a.status, now);

  const save = async () => {
    const problem = formProblem(servers);
    if (problem) return setError(problem);
    setSaving(true);
    setError(null);
    try {
      await client.updateAccount(a.id, patch);
      await store.refreshAccounts();
      setPassword('');
      store.toast('Compte enregistré', 'success');
    } catch (e) {
      setError(errorMessage(e));
    }
    setSaving(false);
  };

  const remove = async () => {
    const ok = await store.confirm({
      title: `Retirer « ${a.label} » de Courrier ?`,
      message: `Ses messages, ses brouillons et son mot de passe sont effacés de cette instance. Rien n'est supprimé chez ${a.email} : vous pourrez rajouter le compte plus tard.`,
      confirmLabel: 'Retirer le compte',
      danger: true,
    });
    if (!ok || !(await store.attempt(() => client.deleteAccount(a.id), 'Compte retiré'))) return;
    nav.back();
    await store.refresh();
  };

  return (
    <SectionShell
      title={a.label}
      action={<IconButton icon="refresh" label="Synchroniser maintenant" className={a.status.state === 'syncing' ? 'is-spinning' : ''} disabled={!a.enabled} onClick={() => void store.attempt(() => client.syncAccount(a.id))} />}
      footer={
        dirty || error ? (
          <>
            {error ? (
              <p className="form-error" role="alert">
                {error}
              </p>
            ) : (
              <span className="spacer" />
            )}
            <button type="button" className="btn is-primary" disabled={saving || !dirty} onClick={() => void save()}>
              {saving ? 'Enregistrement…' : 'Enregistrer'}
            </button>
          </>
        ) : null
      }
    >
      <div className={`status-card${status.bad ? ' is-bad' : ''}`} style={colorVar(color)}>
        <span className="account-dot is-large" aria-hidden="true" />
        <span>
          <strong>{a.email}</strong>
          <small>{status.text}</small>
        </span>
      </div>

      <h2 className="settings-title">Identité</h2>
      <div className="settings-group is-padded">
        <label className="input-row">
          <span>Nom court dans Courrier</span>
          <input type="text" value={label} maxLength={24} onChange={(e) => setLabel(e.target.value)} />
        </label>
        <label className="input-row">
          <span>Votre nom, vu par vos correspondants</span>
          <input type="text" value={displayName} maxLength={80} onChange={(e) => setDisplayName(e.target.value)} />
        </label>
        <label className="input-row">
          <span>Signature</span>
          <textarea rows={3} value={signature} onChange={(e) => setSignature(e.target.value)} placeholder="Ajoutée au bas de vos messages" />
        </label>
        <div className="input-row">
          <span>Couleur</span>
          <Swatches label="Couleur du compte" value={color} onChange={setColor} />
        </div>
      </div>

      <h2 className="settings-title">Synchronisation</h2>
      <div className="settings-group">
        <Switch label="Compte actif" hint="Désactivé, il n'est plus relevé ; son courrier déjà reçu reste lisible" checked={a.enabled} onChange={(enabled) => void store.attempt(() => client.updateAccount(a.id, { enabled })).then(() => store.refreshAccounts())} />
        <Field label="Historique conservé" stacked>
          <Segmented<number> label="Historique" value={days} options={HISTORY_OPTIONS.some((o) => o.value === days) ? HISTORY_OPTIONS : [...HISTORY_OPTIONS.slice(0, 3), { value: days, label: `${days} j` }]} onChange={setDays} />
        </Field>
      </div>
      <Folders accountId={a.id} />

      <h2 className="settings-title">Connexion</h2>
      <div className="settings-group is-padded">
        <PasswordField label="Nouveau mot de passe" value={password} onChange={setPassword} autoComplete="off" />
        <p className="form-hint">Laissez vide pour garder l'actuel. Il est vérifié avant d'être enregistré.</p>
        <details className="more" open={advanced} onToggle={(e) => setAdvanced(e.currentTarget.open)}>
          <summary>Réglages avancés</summary>
          <ServerFields value={servers} onChange={setServers} />
        </details>
      </div>

      <button type="button" className="btn is-quiet is-danger remove-btn" onClick={() => void remove()}>
        <Icon name="trash" size={18} />
        Retirer ce compte
      </button>
    </SectionShell>
  );
}

function Folders({ accountId }: { accountId: string }) {
  const client = useClient();
  const store = useStore();
  const loaded = useLoaded<Folder[]>(`folders:${accountId}`, () => client.listFolders(accountId), 0);
  const [editing, setEditing] = useState<string | null>(null);
  const update = (folder: Folder, patch: { syncEnabled?: boolean; role?: FolderRole }) =>
    void store
      .attempt(() => client.updateFolder(folder.id, patch))
      .then(() => loaded.reload());
  return (
    <>
      <h2 className="settings-title">Dossiers à synchroniser</h2>
      <div className="settings-group">
        {loaded.status === 'loading' ? <Spinner /> : null}
        {loaded.status === 'error' ? <ErrorState message={loaded.error ?? ''} onRetry={loaded.reload} /> : null}
        {(loaded.data ?? []).map((f) => (
          <div key={f.id} className="folder">
            <button type="button" className="folder-name" disabled={f.role === 'inbox'} aria-expanded={editing === f.id} onClick={() => setEditing((e) => (e === f.id ? null : f.id))}>
              <strong>{f.name}</strong>
              <small>
                {[f.role !== 'other' && ROLE_NAMES[f.role] !== f.name ? ROLE_NAMES[f.role] : '', f.syncEnabled ? plural(f.total, 'message', 'messages') : 'non synchronisé'].filter(Boolean).join(', ')}
              </small>
            </button>
            <label className="folder-switch">
              <input type="checkbox" role="switch" aria-label={`Synchroniser ${f.name}`} checked={f.syncEnabled} disabled={f.role === 'inbox'} onChange={(e) => update(f, { syncEnabled: e.target.checked })} />
              <span className="switch" aria-hidden="true" />
            </label>
            {editing === f.id ? (
              <label className="folder-role">
                <span>Ce dossier sert de</span>
                <select
                  value={f.role}
                  onChange={(e) => {
                    setEditing(null);
                    update(f, { role: e.target.value as FolderRole });
                  }}
                >
                  {(Object.keys(ROLE_NAMES) as FolderRole[])
                    .filter((r) => r !== 'inbox')
                    .map((r) => (
                      <option key={r} value={r}>
                        {ROLE_NAMES[r]}
                      </option>
                    ))}
                </select>
              </label>
            ) : null}
          </div>
        ))}
      </div>
    </>
  );
}
