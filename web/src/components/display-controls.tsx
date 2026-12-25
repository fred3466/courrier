/** Contrôles propres à l'écran d'affichage : groupe repliable, choix, couleur, taille, ordre des lignes. */
import { useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent, PointerEvent, ReactNode } from 'react';
import { TEXT_SCALE_RANGE } from '@courrier/shared';
import type { RowLine } from '@courrier/shared';
import { bestInk } from '../lib/contrast';
import { moveLine } from '../lib/look-editor';
import { Icon } from './Icon';
import { Field, IconButton } from './ui';

/** Groupe repliable ; son en-tête résume les réglages en cours. */
export function OptionGroup(props: { id: string; title: string; summary: string; open: boolean; onToggle: () => void; children: ReactNode }) {
  return (
    <section className={`opt-group${props.open ? ' is-open' : ''}`} id={`opt-${props.id}`}>
      <h3>
        <button type="button" className="opt-head" aria-expanded={props.open} aria-controls={`opt-body-${props.id}`} onClick={props.onToggle}>
          <span className="opt-title">
            <span>{props.title}</span>
            <small>{props.summary}</small>
          </span>
          <Icon name={props.open ? 'chevronUp' : 'chevronDown'} size={20} />
        </button>
      </h3>
      {props.open ? (
        <div className="opt-body" id={`opt-body-${props.id}`}>
          {props.children}
        </div>
      ) : null}
    </section>
  );
}

/** Choix unique dont les libellés, trop longs pour un sélecteur segmenté, passent à la ligne. */
export function Choices<T extends string | number>(props: { label: string; hint?: string; value: T; options: Array<[T, string]>; onChange: (value: T) => void }) {
  return (
    <Field label={props.label} hint={props.hint} stacked>
      <div className="choice-chips" role="radiogroup" aria-label={props.label}>
        {props.options.map(([value, label]) => (
          <button key={String(value)} type="button" role="radio" aria-checked={value === props.value} className={value === props.value ? 'is-on' : ''} onClick={() => props.onChange(value)}>
            {label}
          </button>
        ))}
      </div>
    </Field>
  );
}

export function ScaleField(props: { label: string; value: number; onChange: (value: number) => void; min?: number; max?: number }) {
  return (
    <Field label={props.label} hint={`${Math.round(props.value * 100)} %`} stacked>
      <input
        type="range"
        min={props.min ?? TEXT_SCALE_RANGE.min}
        max={props.max ?? TEXT_SCALE_RANGE.max}
        step={0.05}
        value={props.value}
        aria-label={props.label}
        aria-valuetext={`${Math.round(props.value * 100)} %`}
        onChange={(e) => props.onChange(Number(e.target.value))}
      />
    </Field>
  );
}

/** Couleur facultative : celle du thème, quelques suggestions, ou une couleur libre. */
export function ColorChoice(props: { label: string; value: string | null; themeColor: string; suggestions: string[]; onChange: (value: string | null) => void }) {
  const value = props.value?.toLowerCase() ?? null;
  const custom = value !== null && !props.suggestions.includes(value);
  return (
    <div className="color-choice">
      <span className="field-label" aria-hidden="true">
        {props.label}
      </span>
      <div className="color-line" role="radiogroup" aria-label={props.label}>
        <button type="button" role="radio" aria-checked={value === null} aria-label="Valeur du thème" className="tint is-theme" style={{ background: props.themeColor, color: bestInk(props.themeColor) }} onClick={() => props.onChange(null)}>
          Auto
        </button>
        {props.suggestions.map((color) => (
          <button key={color} type="button" role="radio" aria-checked={value === color} aria-label={`Couleur ${color}`} className="tint" style={{ background: color, color: bestInk(color) }} onClick={() => props.onChange(color)}>
            {value === color ? <Icon name="check" size={18} /> : null}
          </button>
        ))}
        <label className={`tint is-custom${custom ? ' is-on' : ''}`} style={custom ? { background: value, color: bestInk(value) } : undefined} title="Autre couleur">
          <input type="color" aria-label={`${props.label} : autre couleur`} value={value ?? props.themeColor} onChange={(e) => props.onChange(e.target.value)} />
          <Icon name={custom ? 'check' : 'plus'} size={18} />
        </label>
      </div>
    </div>
  );
}

export const LINE_NAMES: Record<RowLine, string> = { subject: 'Sujet', who: 'Interlocuteurs', preview: 'Aperçu du contenu' };

/** Trois lignes à ordonner : poignée à faire glisser (ou flèches du clavier) et boutons monter / descendre. */
export function LineOrder(props: { order: RowLine[]; onChange: (order: RowLine[]) => void }) {
  const [drag, setDrag] = useState<{ line: RowLine; order: RowLine[] } | null>(null);
  const [said, setSaid] = useState('');
  const start = useRef({ y: 0, index: 0, height: 1 });
  const handles = useRef(new Map<RowLine, HTMLButtonElement | null>());
  const refocus = useRef<RowLine | null>(null);
  const order = drag?.order ?? props.order;

  // Déplacer un nœud lui fait perdre le focus : on le lui rend.
  useLayoutEffect(() => {
    if (refocus.current) handles.current.get(refocus.current)?.focus();
    refocus.current = null;
  });

  const commit = (line: RowLine, next: RowLine[]) => {
    if (next.join() === props.order.join()) return;
    setSaid(`${LINE_NAMES[line]}, position ${next.indexOf(line) + 1} sur ${next.length}`);
    props.onChange(next);
  };
  const step = (line: RowLine, delta: number) => commit(line, moveLine(order, line, order.indexOf(line) + delta));

  const onKeyDown = (e: KeyboardEvent, line: RowLine) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    e.preventDefault();
    refocus.current = line;
    step(line, e.key === 'ArrowUp' ? -1 : 1);
  };
  const onPointerDown = (e: PointerEvent<HTMLButtonElement>, line: RowLine) => {
    if (e.button !== 0) return;
    start.current = { y: e.clientY, index: props.order.indexOf(line), height: e.currentTarget.closest('li')?.offsetHeight ?? 52 };
    setDrag({ line, order: props.order });
  };
  const target = (clientY: number, line: RowLine) => moveLine(props.order, line, start.current.index + Math.round((clientY - start.current.y) / start.current.height));

  // Suivi au niveau du document : le nœud saisi change de place pendant le geste, ce qui casserait une capture.
  const line = drag?.line;
  useLayoutEffect(() => {
    if (!line) return;
    const move = (e: globalThis.PointerEvent) => setDrag({ line, order: target(e.clientY, line) });
    const up = (e: globalThis.PointerEvent) => {
      setDrag(null);
      if (e.type === 'pointerup') commit(line, target(e.clientY, line));
    };
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', up);
    document.addEventListener('pointercancel', up);
    return () => {
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', up);
      document.removeEventListener('pointercancel', up);
    };
  });

  return (
    <>
      <ol className="line-order">
        {order.map((l, i) => (
          <li key={l} className={drag?.line === l ? 'is-dragged' : ''}>
            <button
              type="button"
              className="line-handle"
              ref={(el) => {
                handles.current.set(l, el);
              }}
              aria-label={`Déplacer « ${LINE_NAMES[l]} », position ${i + 1} sur ${order.length} : flèches haut et bas`}
              onKeyDown={(e) => onKeyDown(e, l)}
              onPointerDown={(e) => onPointerDown(e, l)}
            >
              <Icon name="menu" size={20} />
            </button>
            <span>{LINE_NAMES[l]}</span>
            <IconButton icon="arrowUp" label={`Monter « ${LINE_NAMES[l]} »`} disabled={i === 0} onClick={() => step(l, -1)} />
            <IconButton icon="arrowDown" label={`Descendre « ${LINE_NAMES[l]} »`} disabled={i === order.length - 1} onClick={() => step(l, 1)} />
          </li>
        ))}
      </ol>
      <p className="sr-only" aria-live="polite">
        {said}
      </p>
    </>
  );
}
