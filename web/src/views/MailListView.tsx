/**
 * Liste de conversations (ou de messages à plat) : réception unifiée, libellé, envoyés, archives…
 * Tri, filtre par compte, recherche, balayages, sélection multiple, mise à jour en direct.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ConversationAction,
  ConversationSummary,
  ConversationView,
  Id,
  Label,
  MessageSummary,
  MessageView,
  Priority,
  SortMode,
  SwipeAction,
} from '@courrier/shared';
import { ConversationRow } from '../components/ConversationRow';
import { Icon } from '../components/Icon';
import type { IconName } from '../components/Icon';
import { LabelPickerSheet, PriorityPickerSheet } from '../components/pickers';
import type { TriState } from '../components/pickers';
import { EmptyState, ErrorState, IconButton, MenuItem, Segmented, Sheet } from '../components/ui';
import { colorVar } from '../lib/color';
import { SORT_NAMES, buildRowModel, conversationRowSource, groupRows, messageRowSource } from '../lib/display';
import type { RowContext, RowSource } from '../lib/display';
import { plural } from '../lib/format';
import { useApp, useClient, useNav, useShell, useStore } from '../state/context';
import { usePagedList } from '../state/hooks';
import { useThemeName } from '../state/theme';
import { LabelEditorSheet } from './LabelEditor';

/** Tri et mode choisis par vue, conservés le temps de la session. */
const sortMemory = new Map<string, SortMode>();
const modeMemory = new Map<string, 'conversations' | 'messages'>();

const EMPTY_TEXT: Record<string, { icon: IconName; title: string; text: string }> = {
  inbox: { icon: 'inbox', title: 'Réception vide', text: 'Tout est traité. Le courrier de tous vos comptes arrive ici.' },
  sent: { icon: 'send', title: 'Aucun envoi', text: 'Vos messages envoyés apparaissent ici et dans leurs conversations.' },
  archive: { icon: 'archive', title: 'Aucune archive', text: 'Les conversations archivées quittent la réception et se retrouvent ici.' },
  trash: { icon: 'trash', title: 'Corbeille vide', text: 'Rien à récupérer.' },
  spam: { icon: 'alert', title: 'Aucun indésirable', text: 'Le courrier signalé comme indésirable arrive ici.' },
  unread: { icon: 'mailOpen', title: 'Tout est lu', text: 'Aucune conversation non lue.' },
  flagged: { icon: 'star', title: 'Aucun suivi', text: 'Marquez une conversation « à suivre » pour la retrouver ici.' },
  all: { icon: 'mail', title: 'Aucun courrier', text: 'Ajoutez un compte pour commencer.' },
  label: { icon: 'tag', title: 'Libellé vide', text: 'Ajoutez-y des conversations à la main, ou créez une règle pour qu’il s’alimente seul.' },
};

export function MailListView(props: {
  view: ConversationView;
  title: string;
  /** Écran racine d'un onglet : bouton de menu au lieu du retour. */
  root?: boolean;
  label?: Label;
  activeConversationId?: Id;
}) {
  const { view } = props;
  const client = useClient();
  const store = useStore();
  const nav = useNav();
  const shell = useShell();
  const display = useApp((s) => s.settings.display);
  const heat = useApp((s) => s.settings.heat);
  const accounts = useApp((s) => s.accounts);
  const labels = useApp((s) => s.labels);
  const overview = useApp((s) => s.overview);
  const now = useApp((s) => s.now);
  const theme = useThemeName();
  const version = useApp((s) => s.conversationsVersion);
  const fresh = useApp((s) => s.fresh);
  const globalAccountFilter = useApp((s) => s.accountFilter);
  const syncing = useApp((s) => s.accounts.some((a) => a.status.state === 'syncing'));

  const isInbox = view === 'inbox';
  const flatView: MessageView | null = view === 'inbox' ? 'inbox' : view === 'sent' ? 'sent' : null;
  const [sort, setSortState] = useState<SortMode>(() => sortMemory.get(view) ?? display.defaultSort);
  const [localMode, setLocalMode] = useState<'conversations' | 'messages'>(() => modeMemory.get(view) ?? (view === 'sent' ? 'messages' : 'conversations'));
  const mode: 'conversations' | 'messages' = !flatView ? 'conversations' : isInbox ? display.inboxMode : localMode;
  const accountId = isInbox ? globalAccountFilter : null;

  const [searchOpen, setSearchOpen] = useState(false);
  const [q, setQ] = useState('');
  const [debouncedQ, setDebouncedQ] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setDebouncedQ(q.trim()), 220);
    return () => clearTimeout(t);
  }, [q]);

  const [selection, setSelection] = useState<Set<Id>>(() => new Set());
  const [sheet, setSheet] = useState<null | { kind: 'labels' | 'priority' | 'more'; ids: Id[] } | { kind: 'new-label' } | { kind: 'edit-label' }>(null);
  const selecting = selection.size > 0;

  const setSort = (next: SortMode) => {
    sortMemory.set(view, next);
    setSortState(next);
  };
  const toggleMode = () => {
    const next = mode === 'conversations' ? 'messages' : 'conversations';
    if (isInbox) store.setDisplay({ inboxMode: next });
    else {
      modeMemory.set(view, next);
      setLocalMode(next);
    }
    setSelection(new Set());
  };

  // Conversations : la liste elle-même, ou la table de correspondance des messages à plat.
  const convSort: SortMode = mode === 'messages' ? 'date' : sort;
  const convKey = JSON.stringify([view, convSort, accountId, debouncedQ, mode]);
  const conversations = usePagedList<ConversationSummary>(
    convKey,
    (cursor, limit) =>
      client.listConversations({
        view,
        sort: convSort,
        accountId: accountId ?? undefined,
        q: debouncedQ || undefined,
        cursor,
        limit: mode === 'messages' ? 200 : limit,
      }),
    version,
  );
  const messages = usePagedList<MessageSummary>(
    mode === 'messages' && flatView ? JSON.stringify(['m', flatView, accountId, debouncedQ]) : null,
    (cursor, limit) => client.listMessages({ view: flatView ?? 'inbox', accountId: accountId ?? undefined, q: debouncedQ || undefined, cursor, limit }),
    version,
  );
  const list = mode === 'messages' ? messages : conversations;

  const ctx: RowContext = useMemo(() => ({ accounts, labels, heat, now, theme }), [accounts, labels, heat, now, theme]);
  const sources: RowSource[] = useMemo(() => {
    if (mode === 'messages') {
      const byId = new Map(conversations.items.map((c) => [c.id, c]));
      return messages.items.map((m) => messageRowSource(m, byId.get(m.conversationId), accounts));
    }
    return conversations.items.map(conversationRowSource);
  }, [mode, conversations.items, messages.items, accounts]);
  const groups = useMemo(
    () => groupRows(sources, { enabled: display.groupByDate, sort: convSort, now }),
    [sources, display.groupByDate, convSort, now],
  );
  const models = useMemo(() => new Map(sources.map((s) => [s.id, buildRowModel(s, display, ctx)])), [sources, display, ctx]);
  const sourceById = useMemo(() => new Map(sources.map((s) => [s.id, s])), [sources]);
  const convById = useMemo(() => new Map(conversations.items.map((c) => [c.id, c])), [conversations.items]);

  // La sélection ne garde que ce qui est encore affiché.
  useEffect(() => {
    setSelection((current) => {
      if (current.size === 0) return current;
      const kept = new Set([...current].filter((id) => convById.has(id)));
      return kept.size === current.size ? current : kept;
    });
  }, [convById]);

  const act = useCallback(
    async (ids: Id[], action: ConversationAction['action']) => {
      await Promise.all(ids.map((id) => client.conversationAction(id, { action })));
    },
    [client],
  );

  const archiveOrTrash = useCallback(
    (ids: Id[], action: 'archive' | 'trash') => {
      conversations.removeLocal((c) => ids.includes(c.id));
      messages.removeLocal((m) => ids.includes(m.conversationId));
      setSelection(new Set());
      void store
        .attempt(() => act(ids, action))
        .then((ok) => {
          if (!ok) {
            conversations.reload();
            messages.reload();
            return;
          }
          const what = ids.length > 1 ? `${ids.length} conversations` : 'Conversation';
          const done = action === 'archive' ? (ids.length > 1 ? 'archivées' : 'archivée') : ids.length > 1 ? 'mises à la corbeille' : 'mise à la corbeille';
          store.toast(`${what} ${done}`, 'info', {
            label: 'Annuler',
            run: () => void store.run(() => act(ids, 'moveToInbox')),
          });
        });
    },
    [act, conversations, messages, store],
  );

  const onSwipe = useCallback(
    (rowId: string, action: SwipeAction) => {
      const source = sourceById.get(rowId);
      if (!source) return;
      const convId = source.conversationId;
      switch (action) {
        case 'archive':
        case 'trash':
          if (mode === 'messages' && source.messageId) {
            const messageId = source.messageId;
            messages.removeLocal((m) => m.id === messageId);
            void store.run(() => client.messageAction(messageId, { action }), action === 'archive' ? 'Message archivé' : 'Message mis à la corbeille');
          } else archiveOrTrash([convId], action);
          break;
        case 'toggleRead': {
          const next = source.unreadCount > 0 ? 'markRead' : 'markUnread';
          if (mode === 'messages' && source.messageId) void store.run(() => client.messageAction(source.messageId ?? '', { action: next }));
          else void store.run(() => act([convId], next));
          break;
        }
        case 'flag': {
          const next = source.flagged ? 'unflag' : 'flag';
          if (mode === 'messages' && source.messageId) void store.run(() => client.messageAction(source.messageId ?? '', { action: next }));
          else void store.run(() => act([convId], next));
          break;
        }
        case 'label':
          setSheet({ kind: 'labels', ids: [convId] });
          break;
        case 'priority':
          setSheet({ kind: 'priority', ids: [convId] });
          break;
        case 'none':
          break;
      }
    },
    [act, archiveOrTrash, client, messages, mode, sourceById, store],
  );

  const onOpen = useCallback(
    (rowId: string) => {
      const source = sourceById.get(rowId);
      if (source) nav.go({ name: 'conversation', id: source.conversationId, messageId: source.messageId });
    },
    [nav, sourceById],
  );
  const onToggleSelect = useCallback(
    (rowId: string) => {
      if (mode === 'messages') return;
      setSelection((current) => {
        const next = new Set(current);
        if (next.has(rowId)) next.delete(rowId);
        else next.add(rowId);
        return next;
      });
    },
    [mode],
  );

  const selectedIds = [...selection];
  const selectedConvs = selectedIds.map((id) => convById.get(id)).filter((c): c is ConversationSummary => !!c);
  const sheetConvs = sheet && 'ids' in sheet ? sheet.ids.map((id) => convById.get(id)).filter((c): c is ConversationSummary => !!c) : [];

  const merge = async () => {
    if (selectedIds.length < 2) return;
    const ok = await store.confirm({
      title: `Fusionner ${selectedIds.length} conversations ?`,
      message: 'Leurs messages seront réunis dans la plus ancienne. Vous pourrez ressortir des messages ensuite.',
      confirmLabel: 'Fusionner',
    });
    if (!ok) return;
    const merged = await store.run(() => client.mergeConversations(selectedIds));
    if (!merged) return;
    setSelection(new Set());
    store.toast('Conversations fusionnées', 'success', { label: 'Ouvrir', run: () => nav.go({ name: 'conversation', id: merged.id }) });
  };

  const labelState = (labelId: Id): TriState => {
    const having = sheetConvs.filter((c) => c.labelIds.includes(labelId)).length;
    return having === 0 ? 'none' : having === sheetConvs.length ? 'all' : 'some';
  };
  const commonPriority = (): Priority | null | 'mixed' => {
    const first = sheetConvs[0];
    if (!first) return null;
    return sheetConvs.every((c) => c.priority === first.priority) ? first.priority : 'mixed';
  };

  // Chargement de la suite à l'approche du bas de liste.
  const sentinel = useRef<HTMLDivElement>(null);
  const { loadMore } = list;
  useEffect(() => {
    const el = sentinel.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) loadMore();
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [loadMore, list.nextCursor]);

  const unread = isInbox ? (accountId ? (overview?.byAccount[accountId]?.unread ?? 0) : (overview?.inboxUnread ?? 0)) : (props.label?.unreadCount ?? 0);
  const subtitle =
    list.status !== 'ready'
      ? ''
      : debouncedQ
        ? plural(list.total, 'résultat', 'résultats')
        : unread > 0
          ? plural(unread, 'non lu', 'non lus')
          : plural(list.total, mode === 'messages' ? 'message' : 'conversation', mode === 'messages' ? 'messages' : 'conversations');
  const emptyKey = view.startsWith('label:') ? 'label' : view;
  const empty = EMPTY_TEXT[emptyKey] ?? EMPTY_TEXT['all'];

  return (
    <section className="view" aria-label={props.title}>
      <header className={`topbar${props.label ? ' is-colored' : ''}`} style={props.label ? colorVar(props.label.effectiveColor) : undefined}>
        {selecting ? (
          <>
            <IconButton icon="close" label="Quitter la sélection" onClick={() => setSelection(new Set())} />
            <div className="topbar-title">
              <h1>{plural(selection.size, 'sélectionnée', 'sélectionnées')}</h1>
            </div>
            <IconButton icon="tag" label="Libeller" onClick={() => setSheet({ kind: 'labels', ids: selectedIds })} />
            <IconButton icon="chevronsUp" label="Changer la priorité" onClick={() => setSheet({ kind: 'priority', ids: selectedIds })} />
            <IconButton icon="archive" label="Archiver" onClick={() => archiveOrTrash(selectedIds, 'archive')} />
            <IconButton icon="merge" label="Fusionner" disabled={selection.size < 2} onClick={() => void merge()} />
            <IconButton icon="more" label="Autres actions" onClick={() => setSheet({ kind: 'more', ids: selectedIds })} />
          </>
        ) : searchOpen ? (
          <>
            <IconButton
              icon="back"
              label="Fermer la recherche"
              onClick={() => {
                setSearchOpen(false);
                setQ('');
              }}
            />
            <input
              className="topbar-search"
              type="search"
              autoFocus
              placeholder={`Chercher dans ${props.title.toLowerCase()}`}
              aria-label="Recherche"
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
            {q ? <IconButton icon="close" label="Effacer" onClick={() => setQ('')} /> : null}
          </>
        ) : (
          <>
            {props.root ? (
              <IconButton icon="menu" label="Menu" className="menu-btn" onClick={shell.openDrawer} />
            ) : (
              <IconButton icon="back" label="Retour" onClick={() => nav.back()} />
            )}
            <div className="topbar-title">
              <h1>{props.title}</h1>
              {subtitle ? <p>{subtitle}</p> : null}
            </div>
            <IconButton icon="search" label="Rechercher" onClick={() => setSearchOpen(true)} />
            {flatView ? (
              <IconButton
                icon={mode === 'conversations' ? 'layers' : 'list'}
                label={mode === 'conversations' ? 'Afficher les messages à plat' : 'Regrouper en conversations'}
                onClick={toggleMode}
              />
            ) : null}
            {props.label ? <IconButton icon="sliders" label="Modifier le libellé" onClick={() => setSheet({ kind: 'edit-label' })} /> : null}
            <IconButton icon="refresh" label="Relever le courrier" className={syncing ? 'is-spinning' : ''} onClick={() => void store.refresh()} />
          </>
        )}
      </header>

      <div className="filterbar">
        {mode === 'conversations' ? (
          <Segmented<SortMode>
            label="Tri"
            compact
            value={sort}
            options={[
              { value: 'heat', label: SORT_NAMES.heat },
              { value: 'priority', label: SORT_NAMES.priority },
              { value: 'date', label: SORT_NAMES.date },
            ]}
            onChange={setSort}
          />
        ) : (
          <span className="filter-note">
            <Icon name="list" size={15} /> Messages à plat, par date
          </span>
        )}
        {isInbox && accounts.length > 1 ? (
          <div className="account-chips" role="radiogroup" aria-label="Filtrer par compte">
            <button type="button" role="radio" aria-checked={accountId === null} className={accountId === null ? 'is-on' : ''} onClick={() => store.setAccountFilter(null)}>
              Tous
            </button>
            {accounts.map((a) => (
              <button
                key={a.id}
                type="button"
                role="radio"
                aria-checked={accountId === a.id}
                className={accountId === a.id ? 'is-on' : ''}
                style={colorVar(a.color)}
                onClick={() => store.setAccountFilter(accountId === a.id ? null : a.id)}
              >
                <span className="account-dot" aria-hidden="true" />
                {a.label}
              </button>
            ))}
          </div>
        ) : null}
      </div>

      <div className={`scroll list${list.refreshing ? ' is-refreshing' : ''}`}>
        {list.status === 'loading' ? (
          <div className="skeletons" aria-busy="true" aria-label="Chargement">
            {[0, 1, 2, 3, 4, 5, 6].map((i) => (
              <div key={i} className="skeleton-row" />
            ))}
          </div>
        ) : list.status === 'error' ? (
          <ErrorState message={list.error ?? ''} onRetry={list.reload} />
        ) : sources.length === 0 ? (
          debouncedQ ? (
            <EmptyState icon="search" title={`Aucun résultat pour « ${debouncedQ} »`} text="Essayez un autre mot, un nom ou une adresse." />
          ) : (
            <EmptyState
              icon={empty?.icon ?? 'mail'}
              title={accounts.length === 0 ? 'Aucun compte' : (empty?.title ?? '')}
              text={accounts.length === 0 ? 'Ajoutez une adresse : son courrier arrivera ici.' : empty?.text}
              action={accounts.length === 0 ? { label: 'Ajouter un compte', run: () => nav.go({ name: 'account-add' }) } : undefined}
            />
          )
        ) : (
          <>
            {groups.map((group) => (
              <div key={group.key} className="row-group">
                {group.title ? <h2 className="group-title">{group.title}</h2> : null}
                {group.items.map((source) => {
                  const model = models.get(source.id);
                  if (!model) return null;
                  return (
                    <ConversationRow
                      key={source.id}
                      model={model}
                      selected={selection.has(source.id)}
                      selecting={selecting}
                      fresh={!!fresh[source.conversationId]}
                      active={props.activeConversationId === source.conversationId}
                      swipeLeft={display.swipeLeft}
                      swipeRight={display.swipeRight}
                      onOpen={onOpen}
                      onToggleSelect={mode === 'conversations' ? onToggleSelect : undefined}
                      onLongPress={mode === 'conversations' ? onToggleSelect : undefined}
                      onSwipe={onSwipe}
                    />
                  );
                })}
              </div>
            ))}
            <div ref={sentinel} className="list-end">
              {list.nextCursor ? (
                <button type="button" className="btn is-quiet" onClick={list.loadMore} disabled={list.loadingMore}>
                  {list.loadingMore ? 'Chargement…' : 'Afficher la suite'}
                </button>
              ) : null}
            </div>
          </>
        )}
      </div>

      {sheet?.kind === 'labels' ? (
        <LabelPickerSheet
          title={sheetConvs.length > 1 ? `Libeller ${sheetConvs.length} conversations` : 'Libellés'}
          stateOf={labelState}
          onToggle={async (labelId, add) => {
            await Promise.all(sheet.ids.map((id) => (add ? client.addConversationLabel(id, labelId) : client.removeConversationLabel(id, labelId))));
          }}
          onClose={() => setSheet(null)}
          onCreate={() => setSheet({ kind: 'new-label' })}
        />
      ) : null}
      {sheet?.kind === 'priority' ? (
        <PriorityPickerSheet
          title={sheetConvs.length > 1 ? `Priorité de ${sheetConvs.length} conversations` : 'Priorité'}
          value={commonPriority()}
          allowAuto
          onPick={(priority) => {
            const ids = sheet.ids;
            setSheet(null);
            void store.run(async () => {
              await Promise.all(ids.map((id) => client.updateConversation(id, { priority })));
            }, 'Priorité modifiée');
          }}
          onClose={() => setSheet(null)}
        />
      ) : null}
      {sheet?.kind === 'more' ? (
        <Sheet title={plural(selectedConvs.length, 'conversation', 'conversations')} onClose={() => setSheet(null)}>
          <div className="menu">
            <MenuItem
              icon="mailOpen"
              label="Marquer comme lues"
              onClick={() => {
                setSheet(null);
                void store.run(() => act(selectedIds, 'markRead'));
              }}
            />
            <MenuItem
              icon="mail"
              label="Marquer comme non lues"
              onClick={() => {
                setSheet(null);
                void store.run(() => act(selectedIds, 'markUnread'));
              }}
            />
            <MenuItem
              icon="star"
              label="Suivre"
              onClick={() => {
                setSheet(null);
                void store.run(() => act(selectedIds, 'flag'));
              }}
            />
            <MenuItem
              icon="pin"
              label="Épingler en tête de liste"
              onClick={() => {
                setSheet(null);
                void store.run(async () => {
                  await Promise.all(selectedIds.map((id) => client.updateConversation(id, { pinned: true })));
                });
              }}
            />
            <MenuItem
              icon="check"
              label="Tout sélectionner"
              onClick={() => {
                setSheet(null);
                setSelection(new Set(conversations.items.map((c) => c.id)));
              }}
            />
            <MenuItem
              icon="trash"
              label="Mettre à la corbeille"
              danger
              onClick={() => {
                setSheet(null);
                archiveOrTrash(selectedIds, 'trash');
              }}
            />
          </div>
        </Sheet>
      ) : null}
      {sheet?.kind === 'new-label' ? <LabelEditorSheet onClose={() => setSheet(null)} /> : null}
      {sheet?.kind === 'edit-label' && props.label ? (
        <LabelEditorSheet label={props.label} onClose={() => setSheet(null)} onDeleted={() => nav.back()} />
      ) : null}
    </section>
  );
}
