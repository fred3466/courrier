/** Briques d'interface maison : boutons, feuilles, interrupteurs, états vides. */
import { useEffect, useRef } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { PALETTE, PRIORITY_NAMES, readableTextColor } from '@courrier/shared';
import type { Priority } from '@courrier/shared';
import { colorVar, isHexColor } from '../lib/color';
import { Icon } from './Icon';
import type { IconName } from './Icon';

export function IconButton(props: {
  icon: IconName;
  label: string;
  onClick?: () => void;
  active?: boolean;
  disabled?: boolean;
  filled?: boolean;
  className?: string;
  badge?: number;
}) {
  return (
    <button
      type="button"
      className={`icon-btn${props.active ? ' is-active' : ''}${props.className ? ` ${props.className}` : ''}`}
      aria-label={props.label}
      title={props.label}
      aria-pressed={props.active === undefined ? undefined : props.active}
      disabled={props.disabled}
      onClick={props.onClick}
    >
      <Icon name={props.icon} filled={props.filled} />
      {props.badge ? <span className="icon-btn-badge">{props.badge}</span> : null}
    </button>
  );
}

/** Feuille modale : monte du bas sur téléphone, centrée sur grand écran. */
export function Sheet(props: { title: string; onClose: () => void; children: ReactNode; footer?: ReactNode; tall?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const { onClose } = props;
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      previous?.focus?.();
    };
  }, [onClose]);
  return createPortal(
    <div className="sheet-layer" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`sheet${props.tall ? ' is-tall' : ''}`} role="dialog" aria-modal="true" aria-label={props.title} tabIndex={-1} ref={ref}>
        <header className="sheet-head">
          <h2>{props.title}</h2>
          <IconButton icon="close" label="Fermer" onClick={onClose} />
        </header>
        <div className="sheet-body">{props.children}</div>
        {props.footer ? <footer className="sheet-foot">{props.footer}</footer> : null}
      </div>
    </div>,
    document.body,
  );
}

export interface SegmentOption<T> {
  value: T;
  label: string;
  icon?: IconName;
}

export function Segmented<T extends string | number>(props: {
  label: string;
  options: SegmentOption<T>[];
  value: T;
  onChange: (value: T) => void;
  compact?: boolean;
  iconOnly?: boolean;
}) {
  return (
    <div className={`segmented${props.compact ? ' is-compact' : ''}`} role="radiogroup" aria-label={props.label}>
      {props.options.map((option) => (
        <button
          key={String(option.value)}
          type="button"
          role="radio"
          aria-checked={option.value === props.value}
          aria-label={props.iconOnly ? option.label : undefined}
          title={props.iconOnly ? option.label : undefined}
          className={option.value === props.value ? 'is-on' : ''}
          onClick={() => props.onChange(option.value)}
        >
          {option.icon ? <Icon name={option.icon} size={16} /> : null}
          {props.iconOnly ? null : <span>{option.label}</span>}
        </button>
      ))}
    </div>
  );
}

export function Switch(props: { checked: boolean; onChange: (checked: boolean) => void; label: string; hint?: string }) {
  return (
    <label className="switch-row">
      <span className="switch-text">
        <span>{props.label}</span>
        {props.hint ? <small>{props.hint}</small> : null}
      </span>
      <input type="checkbox" role="switch" checked={props.checked} onChange={(e) => props.onChange(e.target.checked)} />
      <span className="switch" aria-hidden="true" />
    </label>
  );
}

export function Spinner({ label = 'Chargement…' }: { label?: string }) {
  return (
    <div className="spinner" role="status">
      <span className="spinner-dot" aria-hidden="true" />
      <span>{label}</span>
    </div>
  );
}

export function EmptyState(props: { icon: IconName; title: string; text?: string; action?: { label: string; run: () => void } }) {
  return (
    <div className="empty">
      <Icon name={props.icon} size={34} />
      <h3>{props.title}</h3>
      {props.text ? <p>{props.text}</p> : null}
      {props.action ? (
        <button type="button" className="btn" onClick={props.action.run}>
          {props.action.label}
        </button>
      ) : null}
    </div>
  );
}

export function ErrorState(props: { message: string; onRetry?: () => void }) {
  return (
    <div className="empty is-error" role="alert">
      <Icon name="alert" size={34} />
      <h3>Chargement impossible</h3>
      <p>{props.message}</p>
      {props.onRetry ? (
        <button type="button" className="btn" onClick={props.onRetry}>
          Réessayer
        </button>
      ) : null}
    </div>
  );
}

const PRIORITY_ICONS: Record<Priority, IconName> = {
  0: 'bellOff',
  1: 'chevronDown',
  2: 'check',
  3: 'chevronUp',
  4: 'chevronsUp',
};

/** Badge de priorité : une forme par niveau, lisible sans couleur. */
export function PriorityBadge({ level, withName = false }: { level: Priority; withName?: boolean }) {
  return (
    <span className={`prio prio-${level}${withName ? ' has-name' : ''}`} title={`Priorité ${PRIORITY_NAMES[level].toLowerCase()}`}>
      {level === 2 ? null : <Icon name={PRIORITY_ICONS[level]} size={14} />}
      {withName ? <span>{PRIORITY_NAMES[level]}</span> : <span className="sr-only">Priorité {PRIORITY_NAMES[level].toLowerCase()}</span>}
    </span>
  );
}

export function HeatMeter({ value, color, showValue = false }: { value: number; color: string; showValue?: boolean }) {
  const pct = Math.max(0, Math.min(100, value));
  return (
    <span className="heat-meter" title={`Chaleur ${Math.round(pct)} sur 100`}>
      <span className="heat-meter-track" aria-hidden="true">
        <span className="heat-meter-fill" style={{ width: `${pct}%`, background: color }} />
      </span>
      {showValue ? <span className="heat-meter-value">{Math.round(pct)}</span> : <span className="sr-only">Chaleur {Math.round(pct)} sur 100</span>}
    </span>
  );
}

export function LabelChip(props: { name: string; color: string; onClick?: () => void; solid?: boolean }) {
  const style: CSSProperties = props.solid
    ? { background: props.color, color: readableTextColor(props.color), borderColor: 'transparent' }
    : colorVar(props.color);
  if (props.onClick) {
    return (
      <button type="button" className="chip is-button" style={style} onClick={props.onClick}>
        {props.name}
      </button>
    );
  }
  return (
    <span className="chip" style={style}>
      {props.name}
    </span>
  );
}

export function MenuItem(props: {
  icon?: IconName;
  label: string;
  hint?: string;
  onClick: () => void;
  danger?: boolean;
  checked?: boolean | 'mixed';
  trailing?: ReactNode;
  swatch?: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      className={`menu-item${props.danger ? ' is-danger' : ''}`}
      onClick={props.onClick}
      disabled={props.disabled}
      aria-checked={props.checked === undefined ? undefined : props.checked}
      role={props.checked === undefined ? undefined : 'menuitemcheckbox'}
    >
      {props.swatch ? <span className="menu-swatch" style={{ background: props.swatch }} aria-hidden="true" /> : null}
      {props.icon ? <Icon name={props.icon} /> : null}
      <span className="menu-item-text">
        <span>{props.label}</span>
        {props.hint ? <small>{props.hint}</small> : null}
      </span>
      {props.trailing}
      {props.checked === true ? <Icon name="check" className="menu-check" /> : null}
      {props.checked === 'mixed' ? <span className="menu-mixed" aria-hidden="true" /> : null}
    </button>
  );
}

/** Palette de couleurs + couleur libre. */
export function Swatches(props: { value: string | null; onChange: (color: string) => void; label: string }) {
  const custom = props.value && !PALETTE.includes(props.value.toLowerCase()) ? props.value : null;
  return (
    <div className="swatches" role="radiogroup" aria-label={props.label}>
      {PALETTE.map((color) => (
        <button
          key={color}
          type="button"
          role="radio"
          aria-checked={props.value?.toLowerCase() === color}
          aria-label={`Couleur ${color}`}
          className="swatch"
          style={{ background: color }}
          onClick={() => props.onChange(color)}
        >
          {props.value?.toLowerCase() === color ? <Icon name="check" size={18} /> : null}
        </button>
      ))}
      <label className={`swatch swatch-custom${custom ? ' is-on' : ''}`} style={custom ? { background: custom } : undefined} title="Autre couleur">
        <input
          type="color"
          aria-label="Autre couleur"
          value={custom ?? (props.value && isHexColor(props.value) ? props.value : '#888888')}
          onChange={(e) => props.onChange(e.target.value)}
        />
        {custom ? <Icon name="check" size={18} /> : <Icon name="plus" size={18} />}
      </label>
    </div>
  );
}

/** Champ de réglage : libellé, aide, contrôle. */
export function Field(props: { label: string; hint?: string; children: ReactNode; stacked?: boolean }) {
  return (
    <div className={`field${props.stacked ? ' is-stacked' : ''}`}>
      <div className="field-text">
        <span className="field-label">{props.label}</span>
        {props.hint ? <small>{props.hint}</small> : null}
      </div>
      <div className="field-control">{props.children}</div>
    </div>
  );
}
