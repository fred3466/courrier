/** Création et édition d'un libellé : nom, couleur (choisie ou automatique), priorité, épinglage. */
import { useState } from 'react';
import { PALETTE, PRIORITY_NAMES, heatColor } from '@courrier/shared';
import type { Label, LabelInput, Priority } from '@courrier/shared';
import { errorMessage } from '../api/errors';
import { PriorityBadge, Segmented, Sheet, Swatches, Switch } from '../components/ui';
import { plural } from '../lib/format';
import { useApp, useClient, useStore } from '../state/context';

export function LabelEditorSheet(props: { label?: Label; onClose: () => void; onSaved?: (label: Label) => void; onDeleted?: () => void }) {
  const client = useClient();
  const store = useStore();
  const heat = useApp((s) => s.settings.heat);
  const count = useApp((s) => s.labels.length);
  const editing = props.label;
  const [name, setName] = useState(editing?.name ?? '');
  const [description, setDescription] = useState(editing?.description ?? '');
  const [colorMode, setColorMode] = useState<'manual' | 'auto'>(editing?.colorMode ?? 'manual');
  const [color, setColor] = useState(editing?.color ?? PALETTE[count % PALETTE.length] ?? '#2563eb');
  const [priority, setPriority] = useState<Priority>(editing?.priority ?? 2);
  const [pinned, setPinned] = useState(editing?.pinned ?? false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    if (!name.trim()) {
      setError('Donnez un nom au libellé.');
      return;
    }
    setSaving(true);
    setError(null);
    const input: LabelInput = { name: name.trim(), description: description.trim(), colorMode, color, priority, pinned };
    try {
      const saved = editing ? await client.updateLabel(editing.id, input) : await client.createLabel(input);
      await store.refreshLabels();
      store.toast(editing ? 'Libellé enregistré' : `Libellé « ${saved.name} » créé`, 'success');
      props.onSaved?.(saved);
      props.onClose();
    } catch (e) {
      setError(errorMessage(e));
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!editing) return;
    const ok = await store.confirm({
      title: `Supprimer « ${editing.name} » ?`,
      message: `Les ${plural(editing.conversationCount, 'conversation', 'conversations')} du libellé sont conservées, sans ce libellé. Les règles qui l'alimentent sont supprimées.`,
      confirmLabel: 'Supprimer le libellé',
      danger: true,
    });
    if (!ok) return;
    const done = await store.attempt(() => client.deleteLabel(editing.id));
    if (!done) return;
    await store.refreshLabels();
    store.toast('Libellé supprimé', 'success');
    props.onDeleted?.();
    props.onClose();
  };

  const preview = colorMode === 'auto' ? heatColor(editing?.heat ?? 50, heat) : color;

  return (
    <Sheet
      title={editing ? 'Modifier le libellé' : 'Nouveau libellé'}
      onClose={props.onClose}
      tall
      footer={
        <>
          {editing ? (
            <button type="button" className="btn is-quiet is-danger" onClick={() => void remove()}>
              Supprimer
            </button>
          ) : null}
          <span className="spacer" />
          <button type="button" className="btn is-quiet" onClick={props.onClose}>
            Annuler
          </button>
          <button type="button" className="btn is-primary" disabled={saving} onClick={() => void save()}>
            {editing ? 'Enregistrer' : 'Créer le libellé'}
          </button>
        </>
      }
    >
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <label className="input-row">
          <span>Nom</span>
          <div className="input-with-swatch">
            <span className="color-sample is-large" style={{ background: preview }} aria-hidden="true" />
            <input type="text" value={name} onChange={(e) => setName(e.target.value)} placeholder="Ex. Fournisseurs" maxLength={60} autoFocus={!editing} />
          </div>
        </label>
        <label className="input-row">
          <span>Description (facultative)</span>
          <input type="text" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={120} />
        </label>
        <div className="input-row">
          <span>Couleur</span>
          <Segmented
            label="Mode de couleur"
            value={colorMode}
            options={[
              { value: 'manual', label: 'Choisie' },
              { value: 'auto', label: 'Automatique', icon: 'flame' },
            ]}
            onChange={setColorMode}
          />
          {colorMode === 'manual' ? (
            <Swatches label="Couleur du libellé" value={color} onChange={setColor} />
          ) : (
            <>
              <div className="gradient-bar" style={{ background: `linear-gradient(90deg, ${heat.coldColor}, ${heat.warmColor}, ${heat.hotColor})` }}>
                {editing ? <span style={{ left: `${editing.heat}%`, background: preview }} /> : null}
              </div>
              <p className="form-hint">La couleur suit la chaleur du libellé : elle se réchauffe quand son courrier est récent ou souvent consulté.</p>
            </>
          )}
        </div>
        <div className="input-row">
          <span>Priorité</span>
          <div className="prio-choices" role="radiogroup" aria-label="Priorité du libellé">
            {([0, 1, 2, 3, 4] as Priority[]).map((level) => (
              <button key={level} type="button" role="radio" aria-checked={priority === level} className={priority === level ? 'is-on' : ''} onClick={() => setPriority(level)}>
                <PriorityBadge level={level} />
                <span>{PRIORITY_NAMES[level]}</span>
              </button>
            ))}
          </div>
          <p className="form-hint">Ses conversations en héritent, sauf si vous leur fixez une priorité.</p>
        </div>
        <Switch label="Épingler en tête des libellés" checked={pinned} onChange={setPinned} />
        {editing ? (
          <p className="form-hint">
            {editing.ruleCount > 0
              ? `${plural(editing.ruleCount, 'règle alimente', 'règles alimentent')} ce libellé.`
              : 'Aucune règle : ce libellé ne reçoit que vos ajouts à la main.'}
          </p>
        ) : null}
        {error ? (
          <p className="form-error" role="alert">
            {error}
          </p>
        ) : null}
      </form>
    </Sheet>
  );
}
