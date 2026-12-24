/** Libellés : triables par chaleur ou dans l'ordre choisi ; couleur, non-lus, priorité, nombre de conversations. */
import { useMemo, useState } from 'react';
import { heatColor, readableTextColor } from '@courrier/shared';
import type { Label } from '@courrier/shared';
import { Icon } from '../components/Icon';
import { EmptyState, HeatMeter, IconButton, PriorityBadge, Segmented } from '../components/ui';
import { formatAgo, plural } from '../lib/format';
import { useApp, useClient, useNav, useShell, useStore } from '../state/context';
import { LabelEditorSheet } from './LabelEditor';

type LabelSort = 'heat' | 'position';
let rememberedSort: LabelSort = 'heat';

export function LabelsView() {
  const client = useClient();
  const store = useStore();
  const nav = useNav();
  const shell = useShell();
  const labels = useApp((s) => s.labels);
  const heat = useApp((s) => s.settings.heat);
  const now = useApp((s) => s.now);
  const [sort, setSortState] = useState<LabelSort>(rememberedSort);
  const [arranging, setArranging] = useState(false);
  const [editor, setEditor] = useState<null | { label?: Label }>(null);

  const setSort = (next: LabelSort) => {
    rememberedSort = next;
    setSortState(next);
    if (next === 'heat') setArranging(false);
  };

  const ordered = useMemo(() => {
    const list = [...labels];
    if (sort === 'position') list.sort((a, b) => a.position - b.position);
    // Épinglés d'abord, puis les plus chauds.
    else list.sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.heat - a.heat || a.position - b.position);
    return list;
  }, [labels, sort]);

  const move = (index: number, delta: number) => {
    const target = index + delta;
    if (target < 0 || target >= ordered.length) return;
    const ids = ordered.map((l) => l.id);
    const [moved] = ids.splice(index, 1);
    if (!moved) return;
    ids.splice(target, 0, moved);
    void store.attempt(() => client.reorderLabels(ids)).then(() => store.refreshLabels());
  };

  const totalUnread = labels.reduce((sum, l) => sum + l.unreadCount, 0);

  return (
    <section className="view" aria-label="Libellés">
      <header className="topbar">
        <IconButton icon="menu" label="Menu" className="menu-btn" onClick={shell.openDrawer} />
        <div className="topbar-title">
          <h1>Libellés</h1>
          <p>{totalUnread > 0 ? plural(totalUnread, 'non lu', 'non lus') : plural(labels.length, 'libellé', 'libellés')}</p>
        </div>
        <IconButton icon="plus" label="Nouveau libellé" onClick={() => setEditor({})} />
      </header>
      <div className="filterbar">
        <Segmented<LabelSort>
          label="Tri des libellés"
          compact
          value={sort}
          options={[
            { value: 'heat', label: 'Chaleur' },
            { value: 'position', label: 'Mon ordre' },
          ]}
          onChange={setSort}
        />
        {sort === 'position' ? (
          <button type="button" className={`btn is-small${arranging ? ' is-primary' : ''}`} onClick={() => setArranging((a) => !a)}>
            {arranging ? 'Terminé' : 'Réordonner'}
          </button>
        ) : null}
      </div>
      <div className="scroll">
        {ordered.length === 0 ? (
          <EmptyState
            icon="tag"
            title="Aucun libellé"
            text="Un libellé regroupe plusieurs conversations. Il s'alimente à la main ou par des règles."
            action={{ label: 'Créer un libellé', run: () => setEditor({}) }}
          />
        ) : (
          <ul className="label-list">
            {ordered.map((label, index) => (
              <li key={label.id} className="label-row">
                <button type="button" className="label-main" onClick={() => nav.go({ name: 'label', id: label.id })}>
                  <span
                    className="label-case"
                    style={{ background: label.effectiveColor, color: readableTextColor(label.effectiveColor) }}
                    aria-label={label.unreadCount > 0 ? plural(label.unreadCount, 'non lu', 'non lus') : 'Aucun non-lu'}
                  >
                    {label.unreadCount > 0 ? label.unreadCount : ''}
                  </span>
                  <span className="label-text">
                    <span className="label-name">
                      <strong>{label.name}</strong>
                      {label.pinned ? <Icon name="pin" size={14} filled /> : null}
                      {label.colorMode === 'auto' ? <Icon name="flame" size={14} /> : null}
                      {label.priority !== 2 ? <PriorityBadge level={label.priority} /> : null}
                    </span>
                    <small>
                      <span>{plural(label.conversationCount, 'conversation', 'conversations')}</span>
                      {label.lastActivityAt ? <span>{formatAgo(label.lastActivityAt, now)}</span> : null}
                    </small>
                  </span>
                  <HeatMeter value={label.heat} color={heatColor(label.heat, heat)} showValue />
                </button>
                {arranging ? (
                  <span className="label-move">
                    <IconButton icon="arrowUp" label={`Monter ${label.name}`} disabled={index === 0} onClick={() => move(index, -1)} />
                    <IconButton icon="arrowDown" label={`Descendre ${label.name}`} disabled={index === ordered.length - 1} onClick={() => move(index, 1)} />
                  </span>
                ) : (
                  <IconButton icon="sliders" label={`Modifier ${label.name}`} onClick={() => setEditor({ label })} />
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
      {editor ? <LabelEditorSheet label={editor.label} onClose={() => setEditor(null)} /> : null}
    </section>
  );
}
