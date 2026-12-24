/**
 * Lecture d'une conversation : messages reçus et envoyés de tous les comptes, dans l'ordre.
 * En-tête à la couleur de la conversation ; libellés, priorité, couleur, chaleur expliquée ;
 * réponse, transfert, archivage ; regroupement arbitraire (rattacher, scinder).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PRIORITY_NAMES, heatColor } from '@courrier/shared';
import type { MutableRefObject } from 'react';
import type { Account, ConversationDetail, ExternalAction, Id, IsoDate, MessageDetail, MessageSummary, ReplyMode } from '@courrier/shared';
import { errorMessage } from '../api/errors';
import { Icon } from '../components/Icon';
import { MessageBody } from '../components/MessageBody';
import { LinksSheet } from '../components/LinksSheet';
import { ColorPickerSheet, ConversationPickerSheet, LabelPickerSheet, PriorityPickerSheet } from '../components/pickers';
import { EmptyState, ErrorState, HeatMeter, IconButton, LabelChip, MenuItem, PriorityBadge, Sheet, Spinner } from '../components/ui';
import { colorVar } from '../lib/color';
import { displayName, formatFullDate, frenchSpaces, formatListDate, formatSize, initials, participantNames, plural } from '../lib/format';
import { explainHeat } from '../lib/heat-explain';
import { useApp, useClient, useNav, useShell, useStore } from '../state/context';
import { useLoaded } from '../state/hooks';
import { LabelEditorSheet } from './LabelEditor';

/** Détail éventuellement enrichi par le serveur (voir docs/CONTRACT-NOTES.md). */
type DetailWithViews = ConversationDetail & { viewScore?: number; viewScoreAt?: IsoDate | null };

type BodyState = { status: 'loading' } | { status: 'error'; error: string } | { status: 'ready'; detail: MessageDetail };

type SheetState =
  | null
  | { kind: 'labels' | 'priority' | 'color' | 'heat' | 'more' | 'rename' | 'new-label' | 'links' }
  | { kind: 'message' | 'move' | 'message-labels'; messageId: Id };

const COLOR_MODE_NAMES = { inherit: 'héritée', manual: 'choisie', auto: 'automatique' } as const;

export function ConversationView({ id, focusMessageId }: { id: Id; focusMessageId?: Id }) {
  const client = useClient();
  const store = useStore();
  const nav = useNav();
  const shell = useShell();
  const version = useApp((s) => s.conversationsVersion);
  const labels = useApp((s) => s.labels);
  const accounts = useApp((s) => s.accounts);
  const heatSettings = useApp((s) => s.settings.heat);
  const remoteImages = useApp((s) => s.settings.sync.remoteImages);
  const now = useApp((s) => s.now);

  const loaded = useLoaded<DetailWithViews>(`conv:${id}`, () => client.getConversation(id), version);
  const conv = loaded.data;

  const [expanded, setExpanded] = useState<Set<Id>>(() => new Set());
  const [bodies, setBodies] = useState<Record<Id, BodyState>>({});
  const [images, setImages] = useState<Set<Id>>(() => new Set());
  const [sheet, setSheet] = useState<SheetState>(null);
  /** Messages déjà lus repliés entre le premier et celui qui précède la lecture : [début, fin[. */
  const [folded, setFolded] = useState<[number, number] | null>(null);
  const [externalActions, setExternalActions] = useState<ExternalAction[]>([]);
  const [running, setRunning] = useState<Id | null>(null);
  const [scrolled, setScrolled] = useState(false);
  const [splitting, setSplitting] = useState<Set<Id> | null>(null);
  const initialized = useRef<Id | null>(null);
  const focusRef = useRef<HTMLElement | null>(null);
  const markTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // L'ouverture enregistre une consultation : c'est elle qui réchauffe la conversation.
  useEffect(() => {
    client.recordConversationView(id).catch(() => {});
  }, [client, id]);

  // Boutons vers les autres logiciels ; un serveur qui ne les propose pas n'en affiche aucun.
  useEffect(() => {
    let cancelled = false;
    client
      .listExternalActions()
      .then((list) => !cancelled && setExternalActions(list.filter((a) => a.enabled)))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [client]);

  // À l'ouverture : dépliés = non-lus, dernier message, message demandé. Puis tout est marqué lu.
  useEffect(() => {
    if (!conv || initialized.current === conv.id) return;
    initialized.current = conv.id;
    const open = new Set<Id>();
    for (const m of conv.messages) if (!m.flags.seen) open.add(m.id);
    const last = conv.messages[conv.messages.length - 1];
    if (last) open.add(last.id);
    if (focusMessageId) open.add(focusMessageId);
    setExpanded(open);
    setSplitting(null);
    const firstOpen = conv.messages.findIndex((m) => open.has(m.id));
    setFolded(firstOpen >= 4 ? [1, firstOpen - 1] : null);
    if (conv.unreadCount > 0) {
      const convId = conv.id;
      if (markTimer.current !== null) clearTimeout(markTimer.current);
      markTimer.current = setTimeout(() => {
        markTimer.current = null;
        client.conversationAction(convId, { action: 'markRead' }).catch(() => {});
      }, 900);
    }
  }, [client, conv, focusMessageId]);

  // Le minuteur de lecture ne dépend pas des relectures de la conversation : il n'est annulé qu'en quittant l'écran.
  useEffect(
    () => () => {
      if (markTimer.current !== null) clearTimeout(markTimer.current);
      markTimer.current = null;
    },
    [id],
  );

  useEffect(() => {
    if (focusMessageId && conv) focusRef.current?.scrollIntoView({ block: 'start' });
  }, [focusMessageId, conv?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const loadBody = useCallback(
    (messageId: Id, withImages: boolean) => {
      setBodies((b) => ({ ...b, [messageId]: b[messageId]?.status === 'ready' ? (b[messageId] as BodyState) : { status: 'loading' } }));
      client
        .getMessage(messageId, withImages ? { remoteImages: true } : undefined)
        .then((detail) => setBodies((b) => ({ ...b, [messageId]: { status: 'ready', detail } })))
        .catch((error: unknown) => setBodies((b) => ({ ...b, [messageId]: { status: 'error', error: errorMessage(error) } })));
    },
    [client],
  );

  // Le corps d'un message n'est demandé qu'au moment où on le déplie.
  useEffect(() => {
    for (const messageId of expanded) {
      if (!bodies[messageId]) loadBody(messageId, remoteImages === 'always');
    }
  }, [expanded, bodies, loadBody, remoteImages]);

  const accountById = useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts]);

  if (loaded.status === 'loading') {
    return (
      <section className="view conv">
        <header className="topbar">
          {shell.wide ? null : <IconButton icon="back" label="Retour" onClick={() => nav.back()} />}
        </header>
        <Spinner label="Ouverture de la conversation…" />
      </section>
    );
  }
  if (loaded.status === 'error' || !conv) {
    return (
      <section className="view conv">
        <header className="topbar">
          <IconButton icon="back" label="Retour" onClick={() => nav.back()} />
        </header>
        <ErrorState message={loaded.error ?? 'Conversation introuvable.'} onRetry={loaded.reload} />
      </section>
    );
  }

  const color = conv.effectiveColor;
  const convLabels = labels.filter((l) => conv.labelIds.includes(l.id));
  const lastMessage = conv.messages[conv.messages.length - 1];
  const replyTarget = [...conv.messages].reverse().find((m) => m.direction === 'in') ?? lastMessage;
  const explanation = explainHeat(conv, heatSettings, now);

  const update = (patch: Parameters<typeof client.updateConversation>[1], success?: string) =>
    void store.run(() => client.updateConversation(conv.id, patch), success);

  const leave = (action: 'archive' | 'trash') => {
    void store
      .attempt(() => client.conversationAction(conv.id, { action }))
      .then((ok) => {
        if (!ok) return;
        store.toast(action === 'archive' ? 'Conversation archivée' : 'Conversation mise à la corbeille', 'info', {
          label: 'Annuler',
          run: () => void store.run(() => client.conversationAction(conv.id, { action: 'moveToInbox' })),
        });
        nav.back();
      });
  };

  const compose = (mode: ReplyMode, message: MessageSummary | undefined) => {
    if (message) nav.compose({ mode, relatedMessageId: message.id });
  };

  const runAction = async (action: ExternalAction) => {
    setRunning(action.id);
    const result = await store.run(() => client.runExternalAction(conv.id, action.id));
    setRunning(null);
    if (!result) return;
    if (!result.ok) {
      store.toast(`« ${action.name} » a échoué : ${result.error ?? `réponse ${result.status ?? 'inconnue'}`}`, 'error');
      return;
    }
    if (result.error) {
      store.toast(`${action.name} : fait. ${result.error}`, 'info');
      return;
    }
    store.toast(result.link ? `${action.name} : ${result.link.title ?? result.link.externalId} rattaché` : `${action.name} : envoyé à ${action.app}`, 'success');
    loaded.reload();
  };

  const toggle = (messageId: Id) => {
    if (splitting) {
      setSplitting((current) => {
        const next = new Set(current ?? []);
        if (next.has(messageId)) next.delete(messageId);
        else next.add(messageId);
        return next;
      });
      return;
    }
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(messageId)) next.delete(messageId);
      else next.add(messageId);
      return next;
    });
  };

  const split = async (messageIds: Id[]) => {
    const created = await store.run(() => client.splitConversation(conv.id, messageIds));
    setSplitting(null);
    if (!created) return;
    store.toast(`${plural(messageIds.length, 'message sorti', 'messages sortis')} dans une nouvelle conversation`, 'success', {
      label: 'Ouvrir',
      run: () => nav.go({ name: 'conversation', id: created.id }),
    });
  };

  const sheetMessage = sheet && 'messageId' in sheet ? conv.messages.find((m) => m.id === sheet.messageId) : undefined;

  return (
    <section className="view conv" aria-label={conv.title} style={colorVar(color)}>
      <header className="conv-head">
        <div className="conv-head-bar">
          {shell.wide ? null : <IconButton icon="back" label="Retour" onClick={() => nav.back()} />}
          {/* Le titre complet défile avec la conversation ; il se replie alors dans la barre. */}
          <span className="conv-head-title" aria-hidden="true">
            {scrolled ? conv.title : ''}
          </span>
          {conv.inInbox ? (
            <IconButton icon="archive" label="Archiver" onClick={() => leave('archive')} />
          ) : (
            <IconButton
              icon="inbox"
              label="Remettre en réception"
              onClick={() => void store.run(() => client.conversationAction(conv.id, { action: 'moveToInbox' }), 'Conversation remise en réception')}
            />
          )}
          <IconButton icon="trash" label="Mettre à la corbeille" onClick={() => leave('trash')} />
          <IconButton icon="more" label="Autres actions" onClick={() => setSheet({ kind: 'more' })} />
        </div>
      </header>

      <div className="scroll conv-scroll" onScroll={(e) => setScrolled(e.currentTarget.scrollTop > 44)}>
        <div className="conv-intro">
          <h1>{frenchSpaces(conv.title)}</h1>
          <p className="conv-head-sub">
            <span>{participantNames(conv.participants, 5) || 'Moi'}</span>
            <span className="conv-head-count">{plural(conv.messageCount, 'message', 'messages')}</span>
          </p>
        </div>
        <div className="conv-props">
          <div className="conv-labels">
            {convLabels.map((l) => (
              <LabelChip key={l.id} name={l.name} color={l.effectiveColor} onClick={() => nav.go({ name: 'label', id: l.id })} />
            ))}
            <button type="button" className="pill is-add" onClick={() => setSheet({ kind: 'labels' })}>
              <Icon name="tag" size={15} />
              {convLabels.length === 0 ? 'Libeller' : 'Modifier'}
            </button>
          </div>
          <div className="conv-pills">
            <button type="button" className="pill" onClick={() => setSheet({ kind: 'priority' })} aria-label={`Priorité ${PRIORITY_NAMES[conv.effectivePriority]}`}>
              <PriorityBadge level={conv.effectivePriority} withName />
              {conv.priority === null ? <small>auto</small> : null}
            </button>
            <button type="button" className="pill" onClick={() => setSheet({ kind: 'heat' })} aria-label={`Chaleur ${Math.round(conv.heat)} sur 100, voir le détail`}>
              <Icon name="flame" size={15} />
              <strong>{Math.round(conv.heat)}</strong>
              <HeatMeter value={conv.heat} color={heatColor(conv.heat, heatSettings)} />
            </button>
            <button type="button" className="pill" onClick={() => setSheet({ kind: 'color' })}>
              <span className="color-sample" style={{ background: color }} aria-hidden="true" />
              Couleur {COLOR_MODE_NAMES[conv.colorMode]}
            </button>
            <button type="button" className={`pill is-toggle${conv.pinned ? ' is-on' : ''}`} aria-pressed={conv.pinned} onClick={() => update({ pinned: !conv.pinned })}>
              <Icon name="pin" size={15} filled={conv.pinned} />
              {conv.pinned ? 'Épinglée' : 'Épingler'}
            </button>
            <button type="button" className={`pill is-toggle${conv.muted ? ' is-on' : ''}`} aria-pressed={conv.muted} onClick={() => update({ muted: !conv.muted })}>
              <Icon name={conv.muted ? 'bellOff' : 'bell'} size={15} />
              {conv.muted ? 'En sourdine' : 'Sourdine'}
            </button>
            {conv.links
              .filter((link) => link.url && /^https?:/i.test(link.url))
              .map((link) => (
                <a key={link.id} className="pill" href={link.url} target="_blank" rel="noopener noreferrer">
                  <Icon name="link" size={15} />
                  {link.title ?? link.externalId}
                </a>
              ))}
            {externalActions.map((action) => (
              <button key={action.id} type="button" className="pill" disabled={running !== null} onClick={() => void runAction(action)}>
                <Icon name="plug" size={15} />
                {running === action.id ? 'Envoi…' : action.name}
              </button>
            ))}
          </div>
        </div>

        {conv.messages.length === 0 ? (
          <EmptyState icon="mail" title="Conversation vide" text="Une règle l'alimente : les prochains messages correspondants arriveront ici." />
        ) : null}
        {conv.messages.map((m, index) => {
          if (folded && !splitting && index >= folded[0] && index < folded[1]) {
            if (index > folded[0]) return null;
            return (
              <button key="older" type="button" className="msg-older" onClick={() => setFolded(null)}>
                <Icon name="layers" size={16} />
                {folded[1] - folded[0]} messages déjà lus
              </button>
            );
          }
          return (
            <MessageCard
              key={m.id}
              last={m.id === lastMessage?.id}
              message={m}
              account={accountById.get(m.accountId)}
              open={expanded.has(m.id) && !splitting}
              body={bodies[m.id]}
              imagesShown={images.has(m.id) || remoteImages === 'always'}
              checked={splitting ? splitting.has(m.id) : undefined}
              now={now}
              attachmentUrl={(attachmentId) => client.attachmentUrl(m.id, attachmentId)}
              onUnavailable={() => store.toast("Les pièces jointes ne s'ouvrent pas dans la démonstration.", 'info')}
              onToggle={() => toggle(m.id)}
              onRetry={() => loadBody(m.id, images.has(m.id))}
              onShowImages={() => {
                setImages((s) => new Set(s).add(m.id));
                loadBody(m.id, true);
              }}
              onReply={(mode) => compose(mode, m)}
              onRule={() => nav.editRule({ messageId: m.id })}
              onMenu={() => setSheet({ kind: 'message', messageId: m.id })}
              refEl={m.id === focusMessageId ? focusRef : undefined}
            />
          );
        })}
      </div>

      {splitting ? (
        <footer className="conv-reply is-split">
          <button type="button" className="btn is-quiet" onClick={() => setSplitting(null)}>
            Annuler
          </button>
          <button type="button" className="btn is-primary" disabled={splitting.size === 0 || splitting.size >= conv.messages.length} onClick={() => void split([...splitting])}>
            <Icon name="split" size={18} />
            Sortir {plural(splitting.size, 'message', 'messages')}
          </button>
        </footer>
      ) : (
        <footer className="conv-reply">
          <button type="button" className="btn is-primary" onClick={() => compose('reply', replyTarget)}>
            <Icon name="reply" size={18} />
            Répondre
          </button>
          <button type="button" className="btn" onClick={() => compose('replyAll', replyTarget)}>
            <Icon name="replyAll" size={18} />À tous
          </button>
          <button type="button" className="btn" onClick={() => compose('forward', lastMessage)}>
            <Icon name="forward" size={18} />
            Transférer
          </button>
        </footer>
      )}

      {sheet?.kind === 'labels' ? (
        <LabelPickerSheet
          title="Libellés de la conversation"
          stateOf={(labelId) => (conv.labelIds.includes(labelId) ? 'all' : 'none')}
          onToggle={async (labelId, add) => {
            await (add ? client.addConversationLabel(conv.id, labelId) : client.removeConversationLabel(conv.id, labelId));
          }}
          onClose={() => setSheet(null)}
          onCreate={() => setSheet({ kind: 'new-label' })}
        />
      ) : null}
      {sheet?.kind === 'new-label' ? (
        <LabelEditorSheet onClose={() => setSheet(null)} onSaved={(label) => void store.run(() => client.addConversationLabel(conv.id, label.id))} />
      ) : null}
      {sheet?.kind === 'priority' ? (
        <PriorityPickerSheet
          value={conv.priority}
          allowAuto
          autoHint={convLabels.length > 0 ? 'La plus haute priorité de ses libellés' : 'Sans libellé : priorité normale'}
          onPick={(priority) => {
            setSheet(null);
            update({ priority });
          }}
          onClose={() => setSheet(null)}
        />
      ) : null}
      {sheet?.kind === 'color' ? <ColorPickerSheet conversation={conv} onChange={(patch) => update(patch)} onClose={() => setSheet(null)} /> : null}
      {sheet?.kind === 'heat' ? (
        <Sheet title="Pourquoi cette chaleur ?" onClose={() => setSheet(null)}>
          <div className="heat-why">
            <div className="heat-why-total">
              <strong style={{ color: heatColor(explanation.heat, heatSettings) }}>{Math.round(explanation.heat)}</strong>
              <span>sur 100</span>
              <HeatMeter value={explanation.heat} color={heatColor(explanation.heat, heatSettings)} />
            </div>
            <ul>
              {explanation.parts.map((part) => (
                <li key={part.key}>
                  <div className="heat-why-row">
                    <span className="heat-why-name">{part.label}</span>
                    <span className="heat-why-points">+{Math.round(part.points)}</span>
                  </div>
                  <span className="heat-why-bar" aria-hidden="true">
                    <span style={{ width: `${Math.round(part.value * 100)}%` }} />
                  </span>
                  <small>{part.detail}</small>
                </li>
              ))}
            </ul>
            {explanation.muted ? <p className="form-hint">Priorité muette : la chaleur est divisée par quatre.</p> : null}
            <p className="form-hint">Chaque ouverture de cette conversation la réchauffe ; sans consultation, elle refroidit en quelques jours.</p>
            <button
              type="button"
              className="btn is-quiet"
              onClick={() => {
                setSheet(null);
                nav.go({ name: 'settings-section', section: 'heat' });
              }}
            >
              Régler la chaleur
            </button>
          </div>
        </Sheet>
      ) : null}
      {sheet?.kind === 'more' ? (
        <Sheet title="Conversation" onClose={() => setSheet(null)}>
          <div className="menu">
            <MenuItem icon="text" label="Renommer" hint={`Titre actuel : ${conv.title}`} onClick={() => setSheet({ kind: 'rename' })} />
            <MenuItem
              icon="mail"
              label="Marquer comme non lue"
              onClick={() => {
                setSheet(null);
                void store.attempt(() => client.conversationAction(conv.id, { action: 'markUnread' })).then((ok) => ok && nav.back());
              }}
            />
            <MenuItem
              icon="star"
              label={conv.flagged ? 'Ne plus suivre' : 'Suivre'}
              onClick={() => {
                setSheet(null);
                void store.run(() => client.conversationAction(conv.id, { action: conv.flagged ? 'unflag' : 'flag' }));
              }}
            />
            {conv.messages.length > 1 ? (
              <MenuItem
                icon="split"
                label="Sortir des messages"
                hint="Les messages choisis forment une nouvelle conversation"
                onClick={() => {
                  setSheet(null);
                  setSplitting(new Set());
                }}
              />
            ) : null}
            <MenuItem
              icon="link"
              label="Liens vers d'autres logiciels"
              hint={conv.links.length > 0 ? plural(conv.links.length, 'lien', 'liens') : undefined}
              onClick={() => setSheet({ kind: 'links' })}
            />
            <MenuItem
              icon="wand"
              label="Créer une règle depuis cette conversation"
              onClick={() => {
                setSheet(null);
                if (replyTarget) nav.editRule({ messageId: replyTarget.id });
              }}
            />
          </div>
        </Sheet>
      ) : null}
      {sheet?.kind === 'links' ? <LinksSheet conversation={conv} onClose={() => setSheet(null)} /> : null}
      {sheet?.kind === 'rename' ? (
        <RenameSheet
          title={conv.title}
          onClose={() => setSheet(null)}
          onSave={(title) => {
            setSheet(null);
            update({ title }, title === null ? 'Titre automatique rétabli' : 'Conversation renommée');
          }}
        />
      ) : null}
      {sheet?.kind === 'message' && sheetMessage ? (
        <Sheet title={sheetMessage.direction === 'out' ? 'Mon message' : `Message de ${displayName(sheetMessage.from)}`} onClose={() => setSheet(null)}>
          <div className="menu">
            <MenuItem
              icon="mail"
              label="Marquer comme non lu"
              onClick={() => {
                setSheet(null);
                void store.run(() => client.messageAction(sheetMessage.id, { action: 'markUnread' }));
              }}
            />
            <MenuItem
              icon="star"
              label={sheetMessage.flags.flagged ? 'Ne plus suivre ce message' : 'Suivre ce message'}
              onClick={() => {
                setSheet(null);
                void store.run(() => client.messageAction(sheetMessage.id, { action: sheetMessage.flags.flagged ? 'unflag' : 'flag' }));
              }}
            />
            <MenuItem icon="tag" label="Libeller ce message seulement" onClick={() => setSheet({ kind: 'message-labels', messageId: sheetMessage.id })} />
            <MenuItem
              icon="moveTo"
              label="Rattacher à une autre conversation"
              hint="Regroupement à la main : les règles ne le déplaceront plus"
              onClick={() => setSheet({ kind: 'move', messageId: sheetMessage.id })}
            />
            {conv.messages.length > 1 ? (
              <MenuItem
                icon="split"
                label="Sortir dans une nouvelle conversation"
                onClick={() => {
                  setSheet(null);
                  void split([sheetMessage.id]);
                }}
              />
            ) : null}
            <MenuItem
              icon="wand"
              label="Créer une règle depuis ce message"
              onClick={() => {
                setSheet(null);
                nav.editRule({ messageId: sheetMessage.id });
              }}
            />
            <MenuItem
              icon="trash"
              label="Mettre ce message à la corbeille"
              danger
              onClick={() => {
                setSheet(null);
                void store.run(() => client.messageAction(sheetMessage.id, { action: 'trash' }), 'Message mis à la corbeille');
              }}
            />
          </div>
        </Sheet>
      ) : null}
      {sheet?.kind === 'message-labels' && sheetMessage ? (
        <LabelPickerSheet
          title="Libellés de ce message"
          stateOf={(labelId) => (sheetMessage.labelIds.includes(labelId) ? 'all' : 'none')}
          onToggle={async (labelId, add) => {
            await (add ? client.addMessageLabel(sheetMessage.id, labelId) : client.removeMessageLabel(sheetMessage.id, labelId));
          }}
          onClose={() => setSheet(null)}
        />
      ) : null}
      {sheet?.kind === 'move' && sheetMessage ? (
        <ConversationPickerSheet
          title="Rattacher à…"
          excludeId={conv.id}
          onClose={() => setSheet(null)}
          onPick={(target) => {
            setSheet(null);
            const wasLast = conv.messages.length === 1;
            void store
              .run(() => client.moveMessageToConversation(sheetMessage.id, target.id))
              .then((moved) => {
                if (!moved) return;
                store.toast(`Message rattaché à « ${moved.title} »`, 'success', {
                  label: 'Ouvrir',
                  run: () => nav.go({ name: 'conversation', id: moved.id }),
                });
                if (wasLast) nav.replace({ name: 'conversation', id: moved.id });
              });
          }}
        />
      ) : null}
    </section>
  );
}

function RenameSheet(props: { title: string; onSave: (title: string | null) => void; onClose: () => void }) {
  const [value, setValue] = useState(props.title);
  return (
    <Sheet
      title="Renommer la conversation"
      onClose={props.onClose}
      footer={
        <>
          <button type="button" className="btn is-quiet" onClick={() => props.onSave(null)}>
            Titre automatique
          </button>
          <span className="spacer" />
          <button type="button" className="btn is-primary" disabled={!value.trim()} onClick={() => props.onSave(value.trim())}>
            Renommer
          </button>
        </>
      }
    >
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          if (value.trim()) props.onSave(value.trim());
        }}
      >
        <label className="input-row">
          <span>Titre</span>
          <input type="text" value={value} onChange={(e) => setValue(e.target.value)} autoFocus maxLength={140} />
        </label>
        <p className="form-hint">Le titre automatique reprend le sujet du premier message.</p>
      </form>
    </Sheet>
  );
}

function MessageCard(props: {
  message: MessageSummary;
  account: Account | undefined;
  /** Dernier message : les boutons de réponse sont déjà en bas d'écran. */
  last: boolean;
  open: boolean;
  body: BodyState | undefined;
  imagesShown: boolean;
  /** Défini en mode « sortir des messages » : case cochée ou non. */
  checked: boolean | undefined;
  now: number;
  attachmentUrl: (attachmentId: string) => string;
  onUnavailable: () => void;
  onToggle: () => void;
  onRetry: () => void;
  onShowImages: () => void;
  onReply: (mode: ReplyMode) => void;
  onRule: () => void;
  onMenu: () => void;
  refEl?: MutableRefObject<HTMLElement | null>;
}) {
  const { message: m, body } = props;
  const out = m.direction === 'out';
  const detail = body?.status === 'ready' ? body.detail : null;
  const recipients = [...m.to, ...m.cc];
  const accountColor = props.account?.color ?? '#64748b';
  return (
    <article
      className={`msg${out ? ' is-out' : ''}${props.open ? ' is-open' : ''}${m.flags.seen ? '' : ' is-unread'}`}
      ref={(el) => {
        if (props.refEl) props.refEl.current = el;
      }}
    >
      <button type="button" className="msg-head" onClick={props.onToggle} aria-expanded={props.checked === undefined ? props.open : undefined}>
        {props.checked !== undefined ? (
          <span className={`avatar is-small${props.checked ? ' is-checked' : ''}`} role="checkbox" aria-checked={props.checked}>
            {props.checked ? <Icon name="check" size={16} /> : null}
          </span>
        ) : (
          <span className="avatar is-small" style={out ? colorVar(accountColor) : undefined}>
            {out ? <Icon name="reply" size={15} /> : initials(m.from)}
          </span>
        )}
        <span className="msg-who">
          <span className="msg-from">
            <strong>{out ? 'Moi' : displayName(m.from)}</strong>
            {props.account ? (
              <span className="msg-account" style={colorVar(accountColor)}>
                {props.account.label}
              </span>
            ) : null}
          </span>
          {props.open ? (
            <small>à {recipients.length > 0 ? recipients.map(displayName).join(', ') : 'moi'}</small>
          ) : (
            <small className="msg-snippet">{m.snippet}</small>
          )}
        </span>
        <span className="msg-meta">
          <time dateTime={m.date}>{props.open ? formatFullDate(m.date, props.now) : formatListDate(m.date, 'relative', props.now)}</time>
          <span className="msg-icons">
            {m.flags.flagged ? <Icon name="star" size={14} filled className="is-flag" /> : null}
            {m.hasAttachments ? <Icon name="attach" size={14} /> : null}
          </span>
        </span>
      </button>
      {props.open ? (
        <div className="msg-body">
          {!body || body.status === 'loading' ? <Spinner label="Chargement du message…" /> : null}
          {body?.status === 'error' ? <ErrorState message={body.error} onRetry={props.onRetry} /> : null}
          {detail ? (
            <>
              {detail.hasRemoteImages && !props.imagesShown ? (
                <div className="msg-images">
                  <Icon name="image" size={16} />
                  <span>Images distantes masquées</span>
                  <button type="button" className="btn is-small" onClick={props.onShowImages}>
                    Afficher les images
                  </button>
                </div>
              ) : null}
              <MessageBody html={detail.bodyHtml} text={detail.bodyText} allowImages={props.imagesShown} />
              {detail.attachments.length > 0 ? (
                <ul className="attachments" aria-label="Pièces jointes">
                  {detail.attachments.map((a) => {
                    const url = props.attachmentUrl(a.id);
                    const inner = (
                      <>
                        <Icon name={a.contentType.startsWith('image/') ? 'image' : 'attach'} size={16} />
                        <span className="attachment-name">{a.filename}</span>
                        <small>{formatSize(a.size)}</small>
                      </>
                    );
                    return (
                      <li key={a.id}>
                        {url ? (
                          <a className="attachment" href={url} target="_blank" rel="noopener noreferrer">
                            {inner}
                          </a>
                        ) : (
                          <button type="button" className="attachment" onClick={props.onUnavailable}>
                            {inner}
                          </button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              ) : null}
            </>
          ) : null}
          <div className="msg-actions">
            {props.last ? null : (
              <>
                <button type="button" className="btn is-small" onClick={() => props.onReply('reply')}>
                  <Icon name="reply" size={16} />
                  Répondre
                </button>
                <button type="button" className="btn is-small" onClick={() => props.onReply('replyAll')}>
                  <Icon name="replyAll" size={16} />À tous
                </button>
                <button type="button" className="btn is-small" onClick={() => props.onReply('forward')}>
                  <Icon name="forward" size={16} />
                  Transférer
                </button>
              </>
            )}
            <span className="spacer" />
            <IconButton icon="wand" className="rule-btn" label="Créer une règle depuis ce message" onClick={props.onRule} />
            <IconButton icon="more" label="Autres actions sur ce message" onClick={props.onMenu} />
          </div>
        </div>
      ) : null}
    </article>
  );
}
