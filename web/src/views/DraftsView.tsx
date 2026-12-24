/** Brouillons unifiés : ceux de tous les comptes, locaux ou trouvés sur les serveurs, dans une seule liste. */
import type { Draft } from '@courrier/shared';
import { Icon } from '../components/Icon';
import { EmptyState, ErrorState, IconButton } from '../components/ui';
import { colorVar } from '../lib/color';
import { formatListDate, participantNames, plural } from '../lib/format';
import { useApp, useClient, useNav, useShell, useStore } from '../state/context';
import { useLoaded } from '../state/hooks';

export function DraftsView() {
  const client = useClient();
  const store = useStore();
  const nav = useNav();
  const shell = useShell();
  const accounts = useApp((s) => s.accounts);
  const now = useApp((s) => s.now);
  const version = useApp((s) => s.draftsVersion);
  const drafts = useLoaded<Draft[]>('drafts', () => client.listDrafts(), version);
  const items = drafts.data ?? [];

  const remove = async (draft: Draft) => {
    const ok = await store.confirm({
      title: 'Supprimer ce brouillon ?',
      message: draft.subject ? `« ${draft.subject} »` : undefined,
      confirmLabel: 'Supprimer',
      danger: true,
    });
    if (ok) void store.attempt(() => client.deleteDraft(draft.id), 'Brouillon supprimé');
  };

  return (
    <section className="view" aria-label="Brouillons">
      <header className="topbar">
        <IconButton icon="menu" label="Menu" className="menu-btn" onClick={shell.openDrawer} />
        <div className="topbar-title">
          <h1>Brouillons</h1>
          <p>{drafts.status === 'ready' ? `${plural(items.length, 'brouillon', 'brouillons')}, tous comptes` : ''}</p>
        </div>
        <IconButton icon="compose" label="Écrire" onClick={() => nav.compose()} />
      </header>
      <div className="scroll">
        {drafts.status === 'loading' ? (
          <div className="skeletons" aria-busy="true">
            {[0, 1, 2].map((i) => (
              <div key={i} className="skeleton-row" />
            ))}
          </div>
        ) : drafts.status === 'error' ? (
          <ErrorState message={drafts.error ?? ''} onRetry={drafts.reload} />
        ) : items.length === 0 ? (
          <EmptyState
            icon="file"
            title="Aucun brouillon"
            text="Ce que vous commencez à écrire, sur n'importe quel compte, est enregistré ici."
            action={{ label: 'Écrire un message', run: () => nav.compose() }}
          />
        ) : (
          <ul className="draft-list">
            {items.map((draft) => {
              const account = accounts.find((a) => a.id === draft.accountId);
              return (
                <li key={draft.id} className={`draft-row${draft.status === 'error' ? ' has-error' : ''}`} style={colorVar(account?.color ?? '#64748b')}>
                  <button type="button" className="draft-main" onClick={() => nav.compose({ draftId: draft.id })}>
                    <span className="draft-top">
                      <span className="draft-account">
                        <span className="account-dot" aria-hidden="true" />
                        {account?.label ?? 'Compte supprimé'}
                      </span>
                      {draft.origin === 'remote' ? <span className="draft-origin">sur le serveur</span> : null}
                      {draft.replyMode && draft.replyMode !== 'new' ? <Icon name={draft.replyMode === 'forward' ? 'forward' : 'reply'} size={14} /> : null}
                      {draft.attachments.length > 0 ? <Icon name="attach" size={14} /> : null}
                      <time>{formatListDate(draft.updatedAt, 'relative', now)}</time>
                    </span>
                    <strong>{draft.subject || '(sans objet)'}</strong>
                    <span className="draft-to">À : {participantNames([...draft.to, ...draft.cc]) || 'aucun destinataire'}</span>
                    <span className="draft-snippet">{draft.bodyText.replace(/\s+/g, ' ').trim().slice(0, 140) || 'Message vide'}</span>
                    {draft.status === 'error' ? (
                      <span className="draft-error" role="alert">
                        <Icon name="alert" size={14} />
                        {draft.error ?? "L'envoi a échoué."}
                      </span>
                    ) : null}
                  </button>
                  <IconButton icon="trash" label="Supprimer le brouillon" onClick={() => void remove(draft)} />
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
