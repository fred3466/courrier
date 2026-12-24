/** Feuilles de choix : libellés, priorité, couleur, conversation de destination. */
import { useEffect, useState } from 'react';
import { PALETTE, PRIORITY_NAMES, heatColor } from '@courrier/shared';
import type { ColorMode, ConversationSummary, Id, Priority } from '@courrier/shared';
import { colorVar } from '../lib/color';
import { formatListDate, participantNames, plural } from '../lib/format';
import { useApp, useClient, useStore } from '../state/context';
import { usePagedList } from '../state/hooks';
import { Icon } from './Icon';
import { EmptyState, ErrorState, MenuItem, PriorityBadge, Segmented, Sheet, Spinner, Swatches } from './ui';

export type TriState = 'all' | 'some' | 'none';

/** Pose ou retire des libellés ; chaque appui s'applique tout de suite. */
export function LabelPickerSheet(props: {
  title: string;
  stateOf: (labelId: Id) => TriState;
  onToggle: (labelId: Id, add: boolean) => Promise<void>;
  onClose: () => void;
  onCreate?: () => void;
}) {
  const labels = useApp((s) => s.labels);
  const [overrides, setOverrides] = useState<Record<Id, TriState>>({});
  const [busy, setBusy] = useState<Id | null>(null);
  return (
    <Sheet title={props.title} onClose={props.onClose}>
      {labels.length === 0 ? (
        <EmptyState icon="tag" title="Aucun libellé" text="Créez un premier libellé pour regrouper vos conversations." />
      ) : (
        <div className="menu">
          {labels.map((label) => {
            const state = overrides[label.id] ?? props.stateOf(label.id);
            return (
              <MenuItem
                key={label.id}
                swatch={label.effectiveColor}
                label={label.name}
                hint={label.ruleCount > 0 ? `Alimenté par ${plural(label.ruleCount, 'règle', 'règles')}` : undefined}
                checked={state === 'all' ? true : state === 'some' ? 'mixed' : false}
                disabled={busy === label.id}
                trailing={label.priority !== 2 ? <PriorityBadge level={label.priority} /> : undefined}
                onClick={() => {
                  const add = state !== 'all';
                  setBusy(label.id);
                  setOverrides((o) => ({ ...o, [label.id]: add ? 'all' : 'none' }));
                  props
                    .onToggle(label.id, add)
                    .catch(() => setOverrides((o) => ({ ...o, [label.id]: state })))
                    .finally(() => setBusy(null));
                }}
              />
            );
          })}
        </div>
      )}
      {props.onCreate ? (
        <div className="menu menu-sep">
          <MenuItem icon="plus" label="Nouveau libellé" onClick={props.onCreate} />
        </div>
      ) : null}
    </Sheet>
  );
}

const PRIORITY_HINTS: Record<Priority, string> = {
  4: 'En tête de liste, notification insistante',
  3: 'Mise en avant',
  2: 'Comportement habituel',
  1: 'En retrait, sans notification',
  0: 'Reste froide, jamais notifiée',
};

export function PriorityPickerSheet(props: {
  title?: string;
  value: Priority | null | 'mixed';
  /** Propose « Automatique » (priorité héritée des libellés). */
  allowAuto?: boolean;
  autoHint?: string;
  onPick: (priority: Priority | null) => void;
  onClose: () => void;
}) {
  const levels: Priority[] = [4, 3, 2, 1, 0];
  return (
    <Sheet title={props.title ?? 'Priorité'} onClose={props.onClose}>
      <div className="menu">
        {props.allowAuto ? (
          <MenuItem
            icon="wand"
            label="Automatique"
            hint={props.autoHint ?? 'La plus haute priorité de ses libellés'}
            checked={props.value === null}
            onClick={() => props.onPick(null)}
          />
        ) : null}
        {levels.map((level) => (
          <MenuItem
            key={level}
            label={PRIORITY_NAMES[level]}
            hint={PRIORITY_HINTS[level]}
            checked={props.value === level}
            trailing={<PriorityBadge level={level} />}
            onClick={() => props.onPick(level)}
          />
        ))}
      </div>
    </Sheet>
  );
}

/** Couleur d'une conversation : héritée du libellé, choisie, ou automatique selon la chaleur. */
export function ColorPickerSheet(props: {
  conversation: ConversationSummary;
  onChange: (patch: { colorMode: ColorMode; color?: string | null }) => void;
  onClose: () => void;
}) {
  const heat = useApp((s) => s.settings.heat);
  const labels = useApp((s) => s.labels);
  const conv = props.conversation;
  const primary = labels
    .filter((l) => conv.labelIds.includes(l.id))
    .sort((a, b) => b.priority - a.priority || a.position - b.position)[0];
  const hints: Record<ColorMode, string> = {
    inherit: primary ? `Couleur du libellé « ${primary.name} »` : 'Sans libellé : couleur du compte',
    manual: 'Une couleur fixe, rien que pour cette conversation',
    auto: 'Suit la chaleur : du froid au chaud',
  };
  return (
    <Sheet title="Couleur de la conversation" onClose={props.onClose}>
      <div className="form">
        <Segmented<ColorMode>
          label="Mode de couleur"
          value={conv.colorMode}
          options={[
            { value: 'inherit', label: 'Héritée' },
            { value: 'manual', label: 'Choisie' },
            { value: 'auto', label: 'Automatique' },
          ]}
          onChange={(mode) =>
            props.onChange(mode === 'manual' ? { colorMode: mode, color: conv.color ?? conv.effectiveColor } : { colorMode: mode })
          }
        />
        <p className="form-hint">
          <span className="color-sample" style={{ background: conv.effectiveColor }} aria-hidden="true" />
          {hints[conv.colorMode]}
        </p>
        {conv.colorMode === 'manual' ? (
          <Swatches label="Couleur" value={conv.color ?? PALETTE[0] ?? null} onChange={(color) => props.onChange({ colorMode: 'manual', color })} />
        ) : null}
        {conv.colorMode === 'auto' ? (
          <div className="gradient-bar" style={{ background: `linear-gradient(90deg, ${heat.coldColor}, ${heat.warmColor}, ${heat.hotColor})` }}>
            <span style={{ left: `${conv.heat}%`, background: heatColor(conv.heat, heat) }} />
          </div>
        ) : null}
      </div>
    </Sheet>
  );
}

/** Choix d'une conversation de destination (rattacher un message). */
export function ConversationPickerSheet(props: {
  title: string;
  excludeId?: Id;
  onPick: (conversation: ConversationSummary) => void;
  onClose: () => void;
}) {
  const client = useClient();
  const store = useStore();
  const now = useApp((s) => s.now);
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setDebounced(q.trim()), 200);
    return () => clearTimeout(t);
  }, [q]);
  const list = usePagedList<ConversationSummary>(
    `pick:${debounced}`,
    (cursor, limit) => client.listConversations({ view: 'all', sort: 'date', q: debounced || undefined, cursor, limit }),
    0,
  );
  const items = list.items.filter((c) => c.id !== props.excludeId);
  void store;
  return (
    <Sheet title={props.title} onClose={props.onClose} tall>
      <div className="search-field">
        <Icon name="search" size={18} />
        <input type="search" placeholder="Chercher une conversation" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Chercher une conversation" />
      </div>
      {list.status === 'loading' ? <Spinner /> : null}
      {list.status === 'error' ? <ErrorState message={list.error ?? ''} onRetry={list.reload} /> : null}
      {list.status === 'ready' && items.length === 0 ? <EmptyState icon="search" title="Aucune conversation trouvée" /> : null}
      <div className="menu">
        {items.map((conv) => (
          <button key={conv.id} type="button" className="pick-row" style={colorVar(conv.effectiveColor)} onClick={() => props.onPick(conv)}>
            <span className="pick-stripe" aria-hidden="true" />
            <span className="pick-text">
              <strong>{conv.title}</strong>
              <small>{participantNames(conv.participants) || 'Moi'}</small>
            </span>
            <time>{formatListDate(conv.lastMessageAt, 'relative', now)}</time>
          </button>
        ))}
      </div>
    </Sheet>
  );
}
