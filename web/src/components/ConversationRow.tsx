/**
 * Ligne de liste. Elle ne décide rien : tout vient du `RowModel`
 * calculé à partir de `DisplaySettings` (voir lib/display.ts).
 */
import { memo, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent, PointerEvent } from 'react';
import type { SwipeAction } from '@courrier/shared';
import { colorVar } from '../lib/color';
import { SWIPE_ACTION_NAMES } from '../lib/display';
import type { RowModel } from '../lib/display';
import { Icon } from './Icon';
import type { IconName } from './Icon';
import { PriorityBadge } from './ui';

const SWIPE_ICONS: Record<SwipeAction, IconName> = {
  none: 'close',
  archive: 'archive',
  trash: 'trash',
  toggleRead: 'mailOpen',
  flag: 'star',
  label: 'tag',
  priority: 'chevronsUp',
};

const SWIPE_THRESHOLD = 84;
const LONG_PRESS_MS = 450;

export interface RowProps {
  model: RowModel;
  selected?: boolean;
  /** Mode sélection : un appui coche au lieu d'ouvrir. */
  selecting?: boolean;
  fresh?: boolean;
  active?: boolean;
  /** Aperçu des réglages : ligne inerte. */
  inert?: boolean;
  swipeLeft?: SwipeAction;
  swipeRight?: SwipeAction;
  onOpen?: (id: string) => void;
  onToggleSelect?: (id: string) => void;
  onLongPress?: (id: string) => void;
  onSwipe?: (id: string, action: SwipeAction) => void;
}

function RowImpl(props: RowProps) {
  const { model: m } = props;
  const [dx, setDx] = useState(0);
  const [dragging, setDragging] = useState(false);
  const gesture = useRef<{ x: number; y: number; swiping: boolean; cancelled: boolean } | null>(null);
  const longTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const suppressClick = useRef(false);

  const left = props.swipeLeft && props.swipeLeft !== 'none' ? props.swipeLeft : null;
  const right = props.swipeRight && props.swipeRight !== 'none' ? props.swipeRight : null;
  const canSwipe = !props.inert && !props.selecting && (left !== null || right !== null) && !!props.onSwipe;

  const clearLong = () => {
    if (longTimer.current !== null) clearTimeout(longTimer.current);
    longTimer.current = null;
  };

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (props.inert || (e.pointerType === 'mouse' && e.button !== 0)) return;
    gesture.current = { x: e.clientX, y: e.clientY, swiping: false, cancelled: false };
    suppressClick.current = false;
    clearLong();
    if (props.onLongPress && e.pointerType !== 'mouse') {
      longTimer.current = setTimeout(() => {
        longTimer.current = null;
        if (!gesture.current || gesture.current.swiping) return;
        suppressClick.current = true;
        props.onLongPress?.(m.id);
      }, LONG_PRESS_MS);
    }
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const g = gesture.current;
    if (!g || g.cancelled) return;
    const moveX = e.clientX - g.x;
    const moveY = e.clientY - g.y;
    if (!g.swiping) {
      if (Math.abs(moveY) > 10 && Math.abs(moveY) >= Math.abs(moveX)) {
        g.cancelled = true;
        clearLong();
        return;
      }
      if (Math.abs(moveX) > 12 && canSwipe && e.pointerType !== 'mouse') {
        g.swiping = true;
        clearLong();
        setDragging(true);
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {
          // La capture n'est qu'un confort.
        }
      } else if (Math.abs(moveX) > 12) {
        clearLong();
      }
    }
    if (g.swiping) {
      let next = moveX;
      if (next < 0 && !left) next = 0;
      if (next > 0 && !right) next = 0;
      setDx(Math.max(-160, Math.min(160, next)));
    }
  };

  const endGesture = (commit: boolean) => {
    const g = gesture.current;
    gesture.current = null;
    clearLong();
    if (!g || !g.swiping) return;
    suppressClick.current = true;
    setDragging(false);
    const action = dx <= -SWIPE_THRESHOLD ? left : dx >= SWIPE_THRESHOLD ? right : null;
    setDx(0);
    if (commit && action) props.onSwipe?.(m.id, action);
  };

  const activate = () => {
    if (props.inert) return;
    if (props.selecting) props.onToggleSelect?.(m.id);
    else props.onOpen?.(m.id);
  };

  const onClick = () => {
    if (suppressClick.current) {
      suppressClick.current = false;
      return;
    }
    activate();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      activate();
    } else if (e.key === ' ') {
      e.preventDefault();
      props.onToggleSelect?.(m.id);
    }
  };

  const swipeAction = dx < 0 ? left : dx > 0 ? right : null;
  const armed = Math.abs(dx) >= SWIPE_THRESHOLD;
  const classes = [
    'row',
    `density-${m.density}`,
    `color-${m.colorTarget}`,
    m.unread ? 'is-unread' : '',
    props.selected ? 'is-selected' : '',
    props.fresh ? 'is-fresh' : '',
    props.active ? 'is-active' : '',
    m.icons.muted ? 'is-muted' : '',
  ]
    .filter(Boolean)
    .join(' ');
  const hasPreview = m.previewLines > 0 && m.preview !== '';
  const chips = (
    <span className="row-chips">
      {m.chips.map((chip) => (
        <span key={chip.id} className="chip" style={colorVar(chip.color)}>
          {chip.name}
        </span>
      ))}
      {m.extraChips > 0 ? <span className="chip is-more">+{m.extraChips}</span> : null}
    </span>
  );
  const innerStyle: CSSProperties = dx !== 0 || dragging ? { transform: `translateX(${dx}px)`, transition: dragging ? 'none' : undefined } : {};

  return (
    <div className="row-wrap" style={colorVar(m.color)}>
      {swipeAction ? (
        <div className={`row-swipe ${dx < 0 ? 'from-right' : 'from-left'}${armed ? ' is-armed' : ''}`} aria-hidden="true">
          <Icon name={SWIPE_ICONS[swipeAction]} />
          <span>{SWIPE_ACTION_NAMES[swipeAction]}</span>
        </div>
      ) : null}
      <div
        className={classes}
        style={innerStyle}
        role={props.inert ? undefined : 'button'}
        tabIndex={props.inert ? undefined : 0}
        aria-current={props.active ? 'true' : undefined}
        data-row-id={m.id}
        onClick={onClick}
        onKeyDown={onKeyDown}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={() => endGesture(true)}
        onPointerCancel={() => endGesture(false)}
        onContextMenu={(e) => {
          if (props.inert || !props.onLongPress) return;
          e.preventDefault();
          clearLong();
          if (!props.selected) props.onLongPress(m.id);
        }}
      >
        {m.colorTarget === 'stripe' ? <span className="row-stripe" aria-hidden="true" /> : null}
        {m.avatar || props.selecting ? (
          <span
            className={`avatar${props.selected ? ' is-checked' : ''}`}
            role={props.inert ? undefined : 'checkbox'}
            aria-checked={props.inert ? undefined : !!props.selected}
            aria-label={props.inert ? undefined : 'Sélectionner'}
            onClick={(e) => {
              if (props.inert || !props.onToggleSelect) return;
              e.stopPropagation();
              props.onToggleSelect(m.id);
            }}
          >
            {props.selected ? <Icon name="check" size={18} /> : (m.avatar?.initials ?? '')}
          </span>
        ) : null}
        <div className="row-main">
          <div className="row-line1">
            {m.colorTarget === 'dot' ? <span className="row-dot" aria-hidden="true" /> : null}
            <span className="row-primary">{m.primary}</span>
            {m.messageCount > 1 ? <span className="row-count">{m.messageCount}</span> : null}
            <span className="row-date">
              {m.priority ? <PriorityBadge level={m.priority.level} /> : null}
              <time>{m.dateText}</time>
            </span>
          </div>
          <div className="row-secondary">
            {m.icons.outgoing ? <Icon name="reply" size={13} className="row-out" /> : null}
            <span className="row-subject">{m.secondary}</span>
            {m.chipsPlace === 'subject' ? chips : null}
            <span className="row-icons">
              {m.icons.pinned ? <Icon name="pin" size={14} filled /> : null}
              {m.icons.muted ? <Icon name="bellOff" size={14} /> : null}
              {m.icons.draft ? <Icon name="compose" size={14} /> : null}
              {m.icons.flagged ? <Icon name="star" size={14} filled className="is-flag" /> : null}
              {m.icons.attachment ? <Icon name="attach" size={14} /> : null}
              {m.unreadCount > 0 ? <span className="row-unread">{m.unreadCount}</span> : null}
            </span>
          </div>
          {hasPreview || m.chipsPlace === 'inline' || m.chipsPlace === 'below' ? (
            <div className={`row-foot${m.chipsPlace === 'inline' ? ' is-inline' : ''}`}>
              {m.chipsPlace === 'inline' ? chips : null}
              {hasPreview ? (
                <div className={`row-preview${m.previewLines === 1 ? ' is-single' : ''}`} style={{ WebkitLineClamp: m.previewLines }}>
                  {m.preview}
                </div>
              ) : null}
              {m.chipsPlace === 'below' ? chips : null}
            </div>
          ) : null}
        </div>
        {m.accountColors.length > 0 ? (
          <span className="row-accounts" aria-hidden="true">
            {m.accountColors.map((color, i) => (
              <span key={i} style={{ background: color }} />
            ))}
          </span>
        ) : null}
        {m.heat ? (
          <span className="row-heat" aria-hidden="true">
            <span style={{ width: `${m.heat.value}%`, background: m.heat.color }} />
          </span>
        ) : null}
      </div>
    </div>
  );
}

export const ConversationRow = memo(RowImpl);
