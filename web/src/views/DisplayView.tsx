/**
 * Réglages › Affichage. Préréglages en tête, aperçu toujours visible, groupes repliables ;
 * toucher un élément de l'aperçu ouvre le groupe qui le règle.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, MouseEvent, ReactNode } from 'react';
import { BUILTIN_PRESETS, DEFAULT_SETTINGS, MAX_PRESET_NAME, findPreset, lineOrderOf, lookOf } from '@courrier/shared';
import type { ConversationSummary, DisplayPreset, DisplaySettings, RowLine, RowStateStyle, SortMode, SwipeAction } from '@courrier/shared';
import { ConversationRow } from '../components/ConversationRow';
import type { RowPart } from '../components/ConversationRow';
import { Choices, ColorChoice, LINE_NAMES, LineOrder, OptionGroup, ScaleField } from '../components/display-controls';
import { Icon } from '../components/Icon';
import { Field, Segmented, Sheet, Switch } from '../components/ui';
import { MIN_CONTRAST, THEME_ROW, readableOn } from '../lib/contrast';
import type { RowState, ThemeName } from '../lib/contrast';
import { SORT_NAMES, SWIPE_ACTION_NAMES, buildRowModel, conversationRowSource, subjectContrast } from '../lib/display';
import type { RowContext } from '../lib/display';
import { LookHistory, applyPreset, canSaveMore, freeName, isBuiltin, isModified, nameProblem, overwrite, remove, rename, saveAs } from '../lib/look-editor';
import { previewSamples } from '../lib/samples';
import { useApp, useClient, useStore } from '../state/context';
import { useThemeName } from '../state/theme';
import { SectionShell } from './SectionShell';

type GroupId = 'general' | 'order' | 'subject' | 'who' | 'preview' | 'tabs' | 'side' | 'marks' | 'colors' | 'list' | 'swipe';

/** Groupe qui règle chaque élément de la ligne. */
const GROUP_OF: Record<RowPart, GroupId> = {
  subject: 'subject', row: 'subject', who: 'who', avatar: 'who', preview: 'preview', tab: 'tabs', size: 'tabs', date: 'side', star: 'side',
  count: 'marks', unread: 'marks', chips: 'marks', attachment: 'marks', priority: 'marks', heat: 'colors', corner: 'colors', mark: 'colors', accounts: 'colors',
};

/** Conservé tant que l'application est ouverte : on peut aller voir la liste, puis revenir en arrière. */
const history = new LookHistory();

/** Élément visé : celui sous le doigt, ou un tout petit élément juste à côté (coin, onglet, date…). */
function partAt(root: HTMLElement, x: number, y: number): RowPart {
  let best: { part: RowPart; distance: number; area: number } | null = null;
  for (const el of root.querySelectorAll<HTMLElement>('[data-part]')) {
    const part = el.dataset['part'] as RowPart;
    const r = el.getBoundingClientRect();
    if (part === 'row' || r.width === 0) continue;
    const distance = Math.hypot(Math.max(r.left - x, 0, x - r.right), Math.max(r.top - y, 0, y - r.bottom));
    const area = r.width * r.height;
    if (distance > (area < 1200 ? 14 : 0)) continue;
    if (!best || distance < best.distance || (distance === best.distance && area < best.area)) best = { part, distance, area };
  }
  return best?.part ?? 'row';
}

const SUBJECT_COLORS: Record<ThemeName, Record<RowState, string[]>> = {
  light: { unread: ['#0a7a1c', '#1d4ed8', '#b91c1c', '#7e22ce', '#b45309'], read: ['#18212d', '#4b5666', '#1e3a8a', '#14532d', '#7c2d12'] },
  dark: { unread: ['#00ff00', '#4ade80', '#60a5fa', '#fbbf24', '#f472b6'], read: ['#ffffff', '#b3bcc8', '#93c5fd', '#86efac', '#fde68a'] },
};
const BACKGROUNDS: Record<ThemeName, string[]> = {
  light: ['#ffffff', '#e9ebee', '#fef9c3', '#dcfce7', '#dbeafe'],
  dark: ['#000000', '#212121', '#303030', '#14213d', '#12301f'],
};

const SWIPE_OPTIONS: SwipeAction[] = ['none', 'archive', 'trash', 'toggleRead', 'flag', 'label', 'priority'];

const percent = (v: number): string => `${Math.round(v * 100)} %`;
const joined = (...parts: Array<string | false>): string => parts.filter(Boolean).join(', ') || 'Rien';
const THEME_NAMES: Record<ThemeName, string> = { light: 'Clair', dark: 'Sombre' };

const TAB_OPTIONS: Array<[DisplaySettings['accountTab'], string]> = [['none', 'Aucun'], ['name', 'Nom court'], ['address', 'Adresse'], ['addressFolder', 'Adresse et dossier']];
const SENDER_OPTIONS: Array<[DisplaySettings['senderFormat'], string]> = [['name', 'Nom'], ['nameAddress', 'Nom et adresse'], ['address', 'Adresse seule']];
const DATE_OPTIONS: Array<[DisplaySettings['dateFormat'], string]> = [['relative', 'Relative'], ['absolute', 'Absolue'], ['absoluteTime', 'Absolue avec heure']];
const CORNER_OPTIONS: Array<[DisplaySettings['cornerMarker'], string]> = [['none', 'Aucun'], ['conversation', 'Conversation'], ['heat', 'Chaleur'], ['priority', 'Priorité'], ['unread', 'Non lu']];
const TARGET_OPTIONS: Array<[DisplaySettings['colorTarget'], string]> = [['none', 'Aucune'], ['stripe', 'Liseré'], ['background', 'Fond'], ['dot', 'Point']];
const nameIn = <T,>(options: Array<[T, string]>, value: T): string => options.find(([v]) => v === value)?.[1] ?? '';

export function SettingsDisplay() {
  const client = useClient();
  const store = useStore();
  const display = useApp((s) => s.settings.display);
  const heat = useApp((s) => s.settings.heat);
  const accounts = useApp((s) => s.accounts);
  const labels = useApp((s) => s.labels);
  const now = useApp((s) => s.now);
  const appTheme = useThemeName();
  const [real, setReal] = useState<ConversationSummary[]>([]);
  const [open, setOpen] = useState<GroupId | null>(null);
  const [steps, setSteps] = useState(history.size);
  const [chosenTheme, setChosenTheme] = useState<ThemeName | null>(null);
  const [naming, setNaming] = useState<null | 'new' | 'rename'>(null);
  const preview = useRef<HTMLDivElement>(null);
  /** Thème montré par l'aperçu et réglé par les couleurs ; celui de l'application, sauf choix contraire. */
  const theme = chosenTheme ?? appTheme;

  useEffect(() => {
    let cancelled = false;
    client
      .listConversations({ view: 'inbox', sort: 'date', limit: 40 })
      .then((page) => !cancelled && setReal(page.items))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [client]);

  const samples = useMemo(() => previewSamples(real, accounts, labels, now).map(conversationRowSource), [real, accounts, labels, now]);
  const ctx: RowContext = useMemo(() => ({ accounts, labels, heat, now, theme }), [accounts, labels, heat, now, theme]);
  const appCtx: RowContext = useMemo(() => ({ ...ctx, theme: appTheme }), [ctx, appTheme]);

  const set = (patch: Partial<DisplaySettings>) => {
    history.record(display, patch, Date.now());
    setSteps(history.size);
    store.setDisplay(patch);
  };
  const undo = () => {
    const patch = history.undo();
    setSteps(history.size);
    if (patch) store.setDisplay(patch);
  };

  // Le groupe ouvert vient se placer juste sous l'aperçu, qui reste collé en haut.
  useLayoutEffect(() => {
    const scroller = preview.current?.closest('.settings-scroll');
    const group = open ? document.getElementById(`opt-${open}`) : null;
    if (!scroller || !group || !preview.current) return;
    scroller.scrollTop += group.getBoundingClientRect().top - scroller.getBoundingClientRect().top - preview.current.offsetHeight - parseFloat(getComputedStyle(preview.current).top || '0');
  }, [open]);

  const onPreviewClick = (e: MouseEvent<HTMLDivElement>) => {
    setOpen(GROUP_OF[partAt(e.currentTarget, e.clientX, e.clientY)]);
  };

  const preset = findPreset(display);
  const modified = isModified(display);
  const names = [...BUILTIN_PRESETS, ...display.presets].map((p) => p.name);
  const order = lineOrderOf(display);

  const group = (id: GroupId, title: string, summary: string, children: ReactNode) => (
    <OptionGroup key={id} id={id} title={title} summary={summary} open={open === id} onToggle={() => setOpen(open === id ? null : id)}>
      {children}
    </OptionGroup>
  );
  const scale = (line: RowLine) => <ScaleField label="Taille du texte" value={display.textScale[line]} onChange={(v) => set({ textScale: { ...display.textScale, [line]: v } })} />;

  const setState = (state: RowState, patch: Partial<RowStateStyle>) => {
    const colors = display.rowColors;
    set({ rowColors: { ...colors, [theme]: { ...colors[theme], [state]: { ...colors[theme][state], ...patch } } } });
  };
  const stateBlock = (state: RowState) => {
    const chosen = display.rowColors[theme][state];
    const { ratio, subject, background } = subjectContrast(display.rowColors, theme, state);
    return (
      <div className="state-block" key={state} role="group" aria-label={state === 'unread' ? 'Messages non lus' : 'Messages lus'}>
        <h4>{state === 'unread' ? 'Non lu' : 'Lu'}</h4>
        <ColorChoice label="Couleur du sujet" value={chosen.subject} themeColor={THEME_ROW[theme][state].subject} suggestions={SUBJECT_COLORS[theme][state]} onChange={(v) => setState(state, { subject: v })} />
        <ColorChoice label="Fond" value={chosen.background} themeColor={THEME_ROW[theme][state].background} suggestions={BACKGROUNDS[theme]} onChange={(v) => setState(state, { background: v })} />
        {ratio < MIN_CONTRAST ? (
          <div className="contrast-warning" role="status">
            <Icon name="alert" size={18} />
            <span>
              Sujet difficile à lire : contraste de {ratio.toFixed(1).replace('.', ',')} au lieu des {String(MIN_CONTRAST).replace('.', ',')} conseillés
            </span>
            <button type="button" className="btn is-small" onClick={() => setState(state, { subject: readableOn(subject, background) })}>
              Corriger
            </button>
          </div>
        ) : null}
        <Field label="Sujet en gras" stacked>
          <Segmented
            label={`Sujet en gras, ${state === 'unread' ? 'non lu' : 'lu'}`}
            value={chosen.bold === null ? 'auto' : chosen.bold ? 'yes' : 'no'}
            options={[
              { value: 'auto', label: 'Auto' },
              { value: 'yes', label: 'Gras' },
              { value: 'no', label: 'Normal' },
            ]}
            onChange={(v) => setState(state, { bold: v === 'auto' ? null : v === 'yes' })}
          />
        </Field>
      </div>
    );
  };
  const themed = (['light', 'dark'] as const).filter((t) => (['unread', 'read'] as const).some((s) => Object.values(display.rowColors[t][s]).some((v) => v !== null)));

  const saveName = (name: string) => {
    if (naming === 'new') set(saveAs(display, `p-${Date.now().toString(36)}`, name));
    else set(rename(display, display.presetId, name));
    store.toast(naming === 'new' ? `Préréglage « ${name.trim()} » enregistré` : 'Préréglage renommé', 'success');
    setNaming(null);
  };

  return (
    <SectionShell
      title="Affichage"
      action={
        <button type="button" className="btn is-quiet is-small" disabled={steps === 0} aria-label="Annuler le dernier changement" onClick={undo}>
          Annuler
        </button>
      }
    >
      <div className="presets" role="radiogroup" aria-label="Préréglages">
        {[...BUILTIN_PRESETS, ...display.presets].map((p) => (
          <PresetCard key={p.id} preset={p} active={p.id === display.presetId} modified={modified} onApply={() => set(applyPreset(p))}>
            {samples.map((s, i) => (
              <ConversationRow key={i} model={buildRowModel(s, { ...display, ...p.look }, appCtx)} inert />
            ))}
          </PresetCard>
        ))}
      </div>
      <div className="preset-bar">
        <p>
          <strong>{preset?.name ?? 'Personnalisé'}</strong>
          {modified ? ', modifié' : isBuiltin(display) ? ', tel quel' : ''}
        </p>
        <div className="preset-actions">
          {modified && preset && !isBuiltin(display) ? (
            <button type="button" className="btn is-small is-primary" onClick={() => set(overwrite(display))}>
              Mettre à jour
            </button>
          ) : null}
          {modified && canSaveMore(display) ? (
            <button type="button" className={`btn is-small${isBuiltin(display) ? ' is-primary' : ''}`} onClick={() => setNaming('new')}>
              Enregistrer sous…
            </button>
          ) : null}
          {modified && preset ? (
            <button type="button" className="btn is-small" onClick={() => set(applyPreset(preset))}>
              Rétablir
            </button>
          ) : null}
          {!modified && !isBuiltin(display) ? (
            <>
              <button type="button" className="btn is-small" onClick={() => setNaming('rename')}>
                Renommer
              </button>
              <button
                type="button"
                className="btn is-small"
                onClick={() => {
                  set(remove(display, display.presetId));
                  store.toast(`Préréglage « ${preset?.name ?? ''} » supprimé`, 'info', { label: 'Annuler', run: undo });
                }}
              >
                Supprimer
              </button>
            </>
          ) : null}
        </div>
      </div>

      <div className="preview is-tappable" ref={preview} aria-label="Aperçu de la liste">
        <div className="preview-head">
          <span>Touchez un élément pour le régler</span>
          <Segmented
            label="Thème de l'aperçu"
            compact
            value={theme}
            options={[
              { value: 'light', label: 'Clair' },
              { value: 'dark', label: 'Sombre' },
            ]}
            onChange={setChosenTheme}
          />
        </div>
        <div className={`preview-list theme-${theme}`} data-open={open ?? undefined} onClick={onPreviewClick}>
          {samples.map((s) => (
            <ConversationRow key={s.id} model={buildRowModel(s, display, ctx)} inert />
          ))}
        </div>
      </div>

      <h2 className="settings-title">Contenu des lignes</h2>
      {group('order', 'Ordre des lignes', order.map((l) => (l === 'preview' ? 'Aperçu' : LINE_NAMES[l])).join(', '), <LineOrder order={order} onChange={(lineOrder) => set({ lineOrder, senderFirst: lineOrder.indexOf('who') < lineOrder.indexOf('subject') })} />)}
      {group(
        'subject',
        'Sujet, lu et non lu',
        joined(percent(display.textScale.subject), themed.length === 0 ? 'couleurs du thème' : `couleurs choisies (${themed.map((t) => THEME_NAMES[t].toLowerCase()).join(' et ')})`),
        <>
          {scale('subject')}
          <Field label="Couleurs pour le thème" hint="Chaque thème garde ses propres couleurs ; l'aperçu suit" stacked>
            <Segmented
              label="Thème à régler"
              value={theme}
              options={[
                { value: 'light', label: 'Clair' },
                { value: 'dark', label: 'Sombre' },
              ]}
              onChange={setChosenTheme}
            />
          </Field>
          {stateBlock('unread')}
          {stateBlock('read')}
        </>,
      )}
      {group(
        'who',
        'Interlocuteurs et avatar',
        joined(nameIn(SENDER_OPTIONS, display.senderFormat), percent(display.textScale.who), display.showAvatars && 'avatar'),
        <>
          <Choices label="Interlocuteurs" value={display.senderFormat} options={SENDER_OPTIONS} onChange={(senderFormat) => set({ senderFormat })} />
          {scale('who')}
          <Switch label="En gras si non lu" checked={display.boldWho} onChange={(boldWho) => set({ boldWho })} />
          <Switch label="Avatars" hint="Initiales ; un appui dessus sélectionne. Sans avatar, un appui long sélectionne" checked={display.showAvatars} onChange={(showAvatars) => set({ showAvatars })} />
        </>,
      )}
      {group(
        'preview',
        'Aperçu du contenu',
        display.previewLines === 0 ? 'Masqué' : joined(`${display.previewLines} ligne${display.previewLines > 1 ? 's' : ''}`, display.previewHeight === 'fixed' ? 'hauteur fixe' : 'selon le contenu', percent(display.textScale.preview)),
        <>
          <Field label="Nombre de lignes" stacked>
            <Segmented<number>
              label="Lignes d'aperçu"
              value={display.previewLines}
              options={[
                { value: 0, label: 'Aucune' },
                { value: 1, label: '1' },
                { value: 2, label: '2' },
                { value: 3, label: '3' },
              ]}
              onChange={(v) => set({ previewLines: v as DisplaySettings['previewLines'] })}
            />
          </Field>
          <Field label="Hauteur" stacked>
            <Segmented
              label="Hauteur de l'aperçu"
              value={display.previewHeight}
              options={[
                { value: 'content', label: 'Selon le contenu' },
                { value: 'fixed', label: 'Fixe' },
              ]}
              onChange={(previewHeight) => set({ previewHeight })}
            />
          </Field>
          {scale('preview')}
        </>,
      )}
      {group(
        'tabs',
        'Compte et taille du message',
        joined(display.accountTab !== 'none' && `onglet : ${nameIn(TAB_OPTIONS, display.accountTab).toLowerCase()}`, display.sizePlace !== 'none' && 'taille'),
        <>
          <Choices label="Onglet du compte" hint="En haut à gauche, à la couleur du compte" value={display.accountTab} options={TAB_OPTIONS} onChange={(accountTab) => set({ accountTab })} />
          <Choices
            label="Taille du message"
            hint="Celle du dernier message, pièces jointes comprises"
            value={display.sizePlace}
            options={[
              ['none', 'Masquée'],
              ['tab', 'Onglet en haut'],
              ['column', 'Colonne de droite'],
            ]}
            onChange={(sizePlace) => set({ sizePlace })}
          />
        </>,
      )}
      {group(
        'side',
        'Date et étoile de suivi',
        joined(display.datePlace !== 'none' && `date ${nameIn(DATE_OPTIONS, display.dateFormat).toLowerCase()}`, display.starPlace === 'column' ? 'étoile toujours visible' : display.starPlace === 'icons' && 'étoile si suivi'),
        <>
          <Choices label="Date" value={display.dateFormat} options={DATE_OPTIONS} onChange={(dateFormat) => set({ dateFormat })} />
          <Choices
            label="Place de la date"
            value={display.datePlace}
            options={[
              ['line', 'Première ligne'],
              ['column', 'Colonne de droite'],
              ['none', 'Masquée'],
            ]}
            onChange={(datePlace) => set({ datePlace })}
          />
          <Choices
            label="Étoile de suivi"
            hint="Toujours visible, elle se touche directement dans la liste"
            value={display.starPlace}
            options={[
              ['icons', 'Si suivi'],
              ['column', 'Toujours, à droite'],
              ['none', 'Masquée'],
            ]}
            onChange={(starPlace) => set({ starPlace })}
          />
        </>,
      )}
      {group(
        'marks',
        'Pastilles, compteurs, icônes',
        joined(display.showLabelChips && 'libellés', display.showUnreadCount && 'non-lus', display.showMessageCount && 'messages', display.showAttachmentIcon && 'pièce jointe', display.showPriorityBadge && 'priorité'),
        <>
          <Switch label="Pastilles de libellés" checked={display.showLabelChips} onChange={(showLabelChips) => set({ showLabelChips })} />
          {display.showLabelChips ? (
            <Choices
              label="Place des pastilles"
              value={display.chipsPlace}
              options={[
                ['auto', 'Avec l’aperçu'],
                ['line', 'Deuxième ligne'],
                ['below', 'Leur propre ligne'],
              ]}
              onChange={(chipsPlace) => set({ chipsPlace })}
            />
          ) : null}
          <Switch label="Nombre de non-lus" checked={display.showUnreadCount} onChange={(showUnreadCount) => set({ showUnreadCount })} />
          <Switch label="Nombre de messages" hint="Au-delà d'un message dans la conversation" checked={display.showMessageCount} onChange={(showMessageCount) => set({ showMessageCount })} />
          <Switch label="Icône de pièce jointe" checked={display.showAttachmentIcon} onChange={(showAttachmentIcon) => set({ showAttachmentIcon })} />
          {display.showAttachmentIcon ? (
            <Choices
              label="Place de la pièce jointe"
              value={display.attachmentPlace}
              options={[
                ['line', 'Deuxième ligne'],
                ['date', 'Avec la date'],
              ]}
              onChange={(attachmentPlace) => set({ attachmentPlace })}
            />
          ) : null}
          <Switch label="Badge de priorité" hint="Masqué quand la priorité est normale" checked={display.showPriorityBadge} onChange={(showPriorityBadge) => set({ showPriorityBadge })} />
          {display.showPriorityBadge ? (
            <Choices
              label="Place de la priorité"
              value={display.priorityPlace}
              options={[
                ['date', 'Avec la date'],
                ['start', 'En tête de ligne'],
              ]}
              onChange={(priorityPlace) => set({ priorityPlace })}
            />
          ) : null}
        </>,
      )}

      <h2 className="settings-title">Couleurs et apparence</h2>
      {group(
        'colors',
        'Couleur de repère et chaleur',
        joined(display.colorTarget !== 'none' && nameIn(TARGET_OPTIONS, display.colorTarget).toLowerCase(), display.cornerMarker !== 'none' && `coin : ${nameIn(CORNER_OPTIONS, display.cornerMarker).toLowerCase()}`, display.showHeatBar && 'barre de chaleur', display.showAccountStripe && 'liseré de compte'),
        <>
          <Choices label="Marqueur de coin" hint="Triangle en haut à gauche" value={display.cornerMarker} options={CORNER_OPTIONS} onChange={(cornerMarker) => set({ cornerMarker })} />
          <Choices label="Couleur de repère" hint="Où elle se montre sur la ligne" value={display.colorTarget} options={TARGET_OPTIONS} onChange={(colorTarget) => set({ colorTarget })} />
          {display.colorTarget !== 'none' ? (
            <Choices
              label="Elle indique"
              value={display.colorSource}
              options={[
                ['conversation', 'La conversation'],
                ['heat', 'La chaleur'],
                ['account', 'Le compte'],
              ]}
              onChange={(colorSource) => set({ colorSource })}
            />
          ) : null}
          <Switch label="Barre de chaleur" hint="Sous chaque ligne : plus elle est longue, plus c'est chaud" checked={display.showHeatBar} onChange={(showHeatBar) => set({ showHeatBar })} />
          <Switch label="Liseré de compte" hint="À droite : la couleur du compte qui a reçu le courrier" checked={display.showAccountStripe} onChange={(showAccountStripe) => set({ showAccountStripe })} />
        </>,
      )}
      {group(
        'general',
        'Thème, densité, échelle du texte',
        joined({ system: 'Thème du système', light: 'Thème clair', dark: 'Thème sombre' }[display.theme], { compact: 'compacte', normal: 'normale', comfortable: 'aérée' }[display.density], percent(display.fontScale)),
        <>
          <Field label="Thème" stacked>
            <Segmented
              label="Thème"
              value={display.theme}
              options={[
                { value: 'system', label: 'Système' },
                { value: 'light', label: 'Clair' },
                { value: 'dark', label: 'Sombre' },
              ]}
              onChange={(next) => {
                setChosenTheme(null);
                set({ theme: next });
              }}
            />
          </Field>
          <Field label="Densité" stacked>
            <Segmented
              label="Densité"
              value={display.density}
              options={[
                { value: 'compact', label: 'Compacte' },
                { value: 'normal', label: 'Normale' },
                { value: 'comfortable', label: 'Aérée' },
              ]}
              onChange={(density) => set({ density })}
            />
          </Field>
          <ScaleField label="Échelle de toute l'application" min={0.85} max={1.3} value={display.fontScale} onChange={(fontScale) => set({ fontScale })} />
        </>,
      )}

      <h2 className="settings-title">Comportement</h2>
      {group(
        'list',
        'Tri et regroupement',
        joined(`tri par ${SORT_NAMES[display.defaultSort].toLowerCase()}`, display.inboxMode === 'messages' ? 'messages à plat' : 'conversations', display.groupByDate && 'intertitres'),
        <>
          <Field label="Tri par défaut" stacked>
            <Segmented<SortMode>
              label="Tri par défaut"
              value={display.defaultSort}
              options={(['heat', 'priority', 'date'] as const).map((value) => ({ value, label: SORT_NAMES[value] }))}
              onChange={(defaultSort) => set({ defaultSort })}
            />
          </Field>
          <Field label="Réception" stacked>
            <Segmented
              label="Mode de la réception"
              value={display.inboxMode}
              options={[
                { value: 'conversations', label: 'Conversations', icon: 'layers' },
                { value: 'messages', label: 'Messages à plat', icon: 'list' },
              ]}
              onChange={(inboxMode) => set({ inboxMode })}
            />
          </Field>
          <Switch label="Intertitres de regroupement" hint="Par date, par priorité ou par palier de chaleur, selon le tri" checked={display.groupByDate} onChange={(groupByDate) => set({ groupByDate })} />
        </>,
      )}
      {group(
        'swipe',
        'Balayages',
        `${SWIPE_ACTION_NAMES[display.swipeLeft]}, ${SWIPE_ACTION_NAMES[display.swipeRight].toLowerCase()}`,
        (
          [
            ['swipeLeft', 'Vers la gauche'],
            ['swipeRight', 'Vers la droite'],
          ] as const
        ).map(([key, label]) => (
          <Field key={key} label={label}>
            <select value={display[key]} aria-label={`Balayage ${label.toLowerCase()}`} onChange={(e) => set({ [key]: e.target.value as SwipeAction })}>
              {SWIPE_OPTIONS.map((a) => (
                <option key={a} value={a}>
                  {SWIPE_ACTION_NAMES[a]}
                </option>
              ))}
            </select>
          </Field>
        )),
      )}
      <div className="settings-actions">
        <button
          type="button"
          className="btn"
          onClick={() => {
            const { presets: _kept, ...defaults } = DEFAULT_SETTINGS.display;
            set({ ...defaults, lineOrder: lookOf(DEFAULT_SETTINGS.display).lineOrder });
            store.toast('Affichage par défaut rétabli. Vos préréglages sont conservés.', 'info', { label: 'Annuler', run: undo });
          }}
        >
          Tout remettre par défaut
        </button>
      </div>

      {naming ? (
        <NameSheet
          title={naming === 'new' ? 'Enregistrer le préréglage' : 'Renommer le préréglage'}
          initial={naming === 'new' ? freeName('Ma présentation', names) : (preset?.name ?? '')}
          taken={naming === 'new' ? names : names.filter((n) => n !== preset?.name)}
          onSave={saveName}
          onClose={() => setNaming(null)}
        />
      ) : null}
    </SectionShell>
  );
}

/** Miniature fidèle : les deux lignes de l'aperçu, à l'échelle. */
function PresetCard(props: { preset: DisplayPreset; active: boolean; modified: boolean; onApply: () => void; children: ReactNode }) {
  const { preset, active } = props;
  return (
    <div className={`preset-card${active ? ' is-on' : ''}`}>
      <div className="preset-thumb" aria-hidden="true">
        <div>{props.children}</div>
      </div>
      <button type="button" role="radio" aria-checked={active} className="preset-name" onClick={props.onApply}>
        <span>{preset.name}</span>
        {active ? <Icon name={props.modified ? 'compose' : 'check'} size={15} /> : null}
      </button>
    </div>
  );
}

function NameSheet(props: { title: string; initial: string; taken: string[]; onSave: (name: string) => void; onClose: () => void }) {
  const [name, setName] = useState(props.initial);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const id = requestAnimationFrame(() => input.current?.select());
    return () => cancelAnimationFrame(id);
  }, []);
  const submit = () => {
    const problem = nameProblem(name, props.taken);
    if (problem) setError(problem);
    else props.onSave(name);
  };
  return (
    <Sheet
      title={props.title}
      onClose={props.onClose}
      footer={
        <button type="button" className="btn is-primary" style={{ flex: 1 } as CSSProperties} onClick={submit}>
          Enregistrer
        </button>
      }
    >
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <label className="input-row">
          <span>Nom</span>
          <input ref={input} type="text" value={name} maxLength={MAX_PRESET_NAME} onChange={(e) => setName(e.target.value)} />
        </label>
        {error ? (
          <p className="form-error" role="alert">
            {error}
          </p>
        ) : null}
      </form>
    </Sheet>
  );
}
