/** Règles : liste dans l'ordre d'application, puis éditeur guidé avec aperçu en direct du courrier attrapé. */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { PRIORITY_NAMES, subjectSimilarity, validateRuleConditions } from '@courrier/shared';
import type { Address, ConversationSummary, Id, ParticipantField, Priority, Rule, RuleConditions, RuleInput, RulePreview, SubjectCondition } from '@courrier/shared';
import { errorMessage } from '../api/errors';
import { Icon } from '../components/Icon';
import type { IconName } from '../components/Icon';
import { Sentence } from '../components/Sentence';
import { ConversationPickerSheet } from '../components/pickers';
import { EmptyState, ErrorState, IconButton, Segmented, Spinner, Switch } from '../components/ui';
import { colorVar } from '../lib/color';
import { displayName, formatListDate, plural } from '../lib/format';
import { THRESHOLDS, domainOf, parseParticipant, participantText, ruleSentence, suggestRuleName, thresholdText } from '../lib/rule-sentence';
import type { SentenceContext } from '../lib/rule-sentence';
import { useApp, useClient, useNav, useStore } from '../state/context';
import { useLoaded } from '../state/hooks';
import { LabelEditorSheet } from './LabelEditor';
import { SectionShell } from './SectionShell';

/** Titres des conversations visées par des règles (une règle peut survivre à la sienne). */
function useConversationTitles(ids: Id[]): Record<Id, string> {
  const client = useClient();
  const [titles, setTitles] = useState<Record<Id, string>>({});
  const key = [...new Set(ids)].sort().join(' ');
  useEffect(() => {
    let cancelled = false;
    for (const id of key.split(' ').filter(Boolean)) {
      client
        .getConversation(id)
        .then((c) => !cancelled && setTitles((t) => ({ ...t, [id]: c.title })))
        .catch(() => {});
    }
    return () => {
      cancelled = true;
    };
  }, [client, key]);
  return titles;
}

function useSentenceContext(ids: Id[]): SentenceContext {
  const labels = useApp((s) => s.labels);
  const accounts = useApp((s) => s.accounts);
  const conversationTitles = useConversationTitles(ids);
  return useMemo(() => ({ labels, accounts, conversationTitles }), [labels, accounts, conversationTitles]);
}

const targetIds = (rules: Array<Pick<Rule, 'target'>>): Id[] => rules.flatMap((r) => (r.target.kind === 'conversation' && r.target.conversationId ? [r.target.conversationId] : []));

/** Liste de règles ; `labelId` ne garde que celles qui alimentent ce libellé. */
export function RuleList({ rules, onChanged, onOpen, onMove }: { rules: Rule[]; onChanged: () => void; onOpen: (rule: Rule) => void; onMove?: (index: number, delta: number) => void }) {
  const client = useClient();
  const store = useStore();
  const ctx = useSentenceContext(targetIds(rules));
  const [busy, setBusy] = useState<Id | null>(null);
  return (
    <ul className="item-list">
      {rules.map((rule, index) => (
        <li key={rule.id} className={`rule-row${rule.enabled ? '' : ' is-off'}`}>
          <button type="button" className="rule-main" onClick={() => onOpen(rule)}>
            <strong>{rule.name}</strong>
            <span className="rule-sentence">
              <Sentence parts={ruleSentence(rule, ctx)} />
            </span>
            <small>{rule.matchCount > 0 ? plural(rule.matchCount, 'message attrapé', 'messages attrapés') : 'Aucun message attrapé'}</small>
            {rule.error ? (
              <small className="rule-error" role="alert">
                <Icon name="alert" size={14} />
                {rule.error}
              </small>
            ) : null}
          </button>
          {onMove ? (
            <span className="label-move">
              <IconButton icon="arrowUp" label={`Monter « ${rule.name} »`} disabled={index === 0} onClick={() => onMove(index, -1)} />
              <IconButton icon="arrowDown" label={`Descendre « ${rule.name} »`} disabled={index === rules.length - 1} onClick={() => onMove(index, 1)} />
            </span>
          ) : (
            <label className="folder-switch">
              <input
                type="checkbox"
                role="switch"
                aria-label={`Règle « ${rule.name} » active`}
                checked={rule.enabled}
                disabled={busy === rule.id}
                onChange={(e) => {
                  setBusy(rule.id);
                  void store
                    .attempt(() => client.updateRule(rule.id, { enabled: e.target.checked }))
                    .then(() => {
                      setBusy(null);
                      onChanged();
                    });
                }}
              />
              <span className="switch" aria-hidden="true" />
            </label>
          )}
        </li>
      ))}
    </ul>
  );
}

export function RulesView() {
  const client = useClient();
  const nav = useNav();
  const store = useStore();
  const loaded = useLoaded<Rule[]>('rules', () => client.listRules(), 0);
  const rules = loaded.data ?? [];
  const [arranging, setArranging] = useState(false);
  const canArrange = !!client.reorderRules && rules.length > 1;
  const move = (index: number, delta: number) => {
    const ids = rules.map((r) => r.id);
    const [moved] = ids.splice(index, 1);
    if (!moved) return;
    ids.splice(index + delta, 0, moved);
    void store.attempt(async () => client.reorderRules?.(ids)).then(() => loaded.reload());
  };
  return (
    <SectionShell title="Règles" action={<IconButton icon="plus" label="Nouvelle règle" onClick={() => nav.editRule()} />}>
      {loaded.status === 'loading' ? <Spinner /> : null}
      {loaded.status === 'error' ? <ErrorState message={loaded.error ?? ''} onRetry={loaded.reload} /> : null}
      {loaded.status === 'ready' && rules.length === 0 ? (
        <EmptyState icon="wand" title="Aucune règle" text="Une règle range seule le courrier : par interlocuteur, par sujet et ses variantes, vers un libellé ou une conversation." action={{ label: 'Créer une règle', run: () => nav.editRule() }} />
      ) : null}
      {rules.length > 0 ? (
        <>
          <p className="settings-intro">
            Appliquées de haut en bas à chaque message reçu. Toutes celles qui correspondent s'appliquent : pour la priorité, la dernière l'emporte ; pour la conversation, la première.
          </p>
          {canArrange ? (
            <button type="button" className={`btn is-small rules-arrange${arranging ? ' is-primary' : ''}`} onClick={() => setArranging((a) => !a)}>
              {arranging ? 'Terminé' : 'Réordonner'}
            </button>
          ) : null}
          <RuleList rules={rules} onChanged={loaded.reload} onOpen={(rule) => nav.editRule({ ruleId: rule.id })} {...(arranging && canArrange ? { onMove: move } : {})} />
        </>
      ) : null}
    </SectionShell>
  );
}

// ───────────────────────────── Éditeur ─────────────────────────────

type BlockKey = 'participants' | 'subject' | 'body' | 'accountIds' | 'hasAttachment';

const BLOCKS: Array<{ key: BlockKey; icon: IconName; label: string }> = [
  { key: 'participants', icon: 'user', label: 'Interlocuteurs' },
  { key: 'subject', icon: 'text', label: 'Sujet' },
  { key: 'body', icon: 'mail', label: 'Contenu' },
  { key: 'accountIds', icon: 'at', label: 'Compte' },
  { key: 'hasAttachment', icon: 'attach', label: 'Pièce jointe' },
];

const EMPTY: Required<Pick<RuleConditions, 'participants' | 'subject' | 'body' | 'accountIds' | 'hasAttachment'>> = {
  participants: { values: [], fields: ['from'], mode: 'any' },
  subject: { mode: 'variant', value: '', threshold: THRESHOLDS.initial },
  body: { contains: '' },
  accountIds: [],
  hasAttachment: true,
};

/** Retire les blocs laissés vides avant l'envoi. */
export function cleanConditions(c: RuleConditions): RuleConditions {
  return {
    match: c.match,
    ...(c.participants?.values.length ? { participants: c.participants } : {}),
    ...(c.subject?.value.trim() ? { subject: { ...c.subject, value: c.subject.value.trim(), threshold: c.subject.mode === 'variant' ? (c.subject.threshold ?? THRESHOLDS.initial) : undefined } } : {}),
    ...(c.body?.contains.trim() ? { body: { contains: c.body.contains.trim() } } : {}),
    ...(c.accountIds?.length ? { accountIds: c.accountIds } : {}),
    ...(typeof c.hasAttachment === 'boolean' ? { hasAttachment: c.hasAttachment } : {}),
  };
}

export function RuleEditorView(props: { ruleId?: Id; messageId?: Id; labelId?: Id }) {
  const client = useClient();
  const firstLabel = useApp((s) => s.labels[0]?.id ?? '');
  const loaded = useLoaded<RuleInput>(
    'rule',
    async () => {
      if (props.ruleId) {
        const rule = (await client.listRules()).find((r) => r.id === props.ruleId);
        if (!rule) throw new Error("Cette règle n'existe plus.");
        return { name: rule.name, enabled: rule.enabled, conditions: rule.conditions, target: rule.target, actions: rule.actions };
      }
      if (props.messageId) return client.suggestRule(props.messageId);
      return {
        name: '',
        enabled: true,
        conditions: { match: 'all', participants: { ...EMPTY.participants } },
        target: props.labelId || firstLabel ? { kind: 'label', labelId: props.labelId ?? firstLabel, scope: 'conversation' } : { kind: 'conversation', conversationId: null, title: '' },
        actions: {},
      };
    },
    0,
  );
  if (!loaded.data) {
    return (
      <SectionShell title={props.ruleId ? 'Règle' : 'Nouvelle règle'}>
        {loaded.status === 'error' ? <ErrorState message={loaded.error ?? ''} onRetry={loaded.reload} /> : <Spinner label={props.messageId ? 'Analyse du message…' : undefined} />}
      </SectionShell>
    );
  }
  return <RuleEditor initial={loaded.data} ruleId={props.ruleId} fromMessage={!!props.messageId} />;
}

function Block(props: { icon: IconName; label: string; onRemove: () => void; children: ReactNode }) {
  return (
    <div className="rule-block">
      <div className="rule-block-head">
        <Icon name={props.icon} size={17} />
        <strong>{props.label}</strong>
        <IconButton icon="close" label={`Retirer la condition ${props.label}`} onClick={props.onRemove} />
      </div>
      {props.children}
    </div>
  );
}

function RuleEditor({ initial, ruleId, fromMessage }: { initial: RuleInput; ruleId?: Id; fromMessage: boolean }) {
  const client = useClient();
  const store = useStore();
  const nav = useNav();
  const accounts = useApp((s) => s.accounts);
  const labels = useApp((s) => s.labels);
  const now = useApp((s) => s.now);
  const [name, setName] = useState(ruleId ? initial.name : '');
  const [conditions, setConditions] = useState<RuleConditions>(initial.conditions);
  const [target, setTarget] = useState(initial.target);
  const [actions, setActions] = useState(initial.actions ?? {});
  const [applyNow, setApplyNow] = useState(true);
  const [preview, setPreview] = useState<{ status: 'idle' | 'loading' | 'ready' | 'error'; data?: RulePreview; error?: string }>({ status: 'idle' });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [picking, setPicking] = useState<null | 'conversation' | 'label'>(null);
  const [pickedTitle, setPickedTitle] = useState<Record<Id, string>>({});
  const touched = useRef(false);
  const known = useSentenceContext(targetIds([{ target }]));
  const ctx = useMemo(() => ({ ...known, conversationTitles: { ...known.conversationTitles, ...pickedTitle } }), [known, pickedTitle]);

  const cleaned = useMemo(() => cleanConditions(conditions), [conditions]);
  const problems = validateRuleConditions(cleaned);
  const key = JSON.stringify(cleaned);

  // Aperçu en direct : une seule demande une fois la saisie posée, et seule la dernière réponse compte.
  useEffect(() => {
    if (problems.length > 0) {
      setPreview({ status: 'idle' });
      return;
    }
    let cancelled = false;
    setPreview((p) => ({ ...p, status: 'loading' }));
    const timer = setTimeout(() => {
      client
        .previewRule({ conditions: JSON.parse(key) as RuleConditions })
        .then((data) => !cancelled && setPreview({ status: 'ready', data }))
        .catch((e: unknown) => !cancelled && setPreview({ status: 'error', error: errorMessage(e) }));
    }, 320);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [client, key, problems.length]);

  const change = (patch: Partial<RuleConditions>) => {
    touched.current = true;
    setError(null);
    setConditions((c) => ({ ...c, ...patch }));
  };
  const drop = (block: BlockKey) => change({ [block]: undefined });
  const active = BLOCKS.filter((b) => conditions[b.key] !== undefined);
  const missing = BLOCKS.filter((b) => conditions[b.key] === undefined && (b.key !== 'accountIds' || accounts.length > 1));

  const leave = async () => {
    if (touched.current && !(await store.confirm({ title: 'Abandonner cette règle ?', message: 'Vos modifications ne sont pas enregistrées.', confirmLabel: 'Abandonner', cancelLabel: 'Continuer', danger: true }))) return;
    nav.back();
  };

  const save = async () => {
    const problem = problems[0] ?? (target.kind === 'label' && !labels.some((l) => l.id === target.labelId) ? 'Choisissez le libellé à alimenter.' : target.kind === 'conversation' && !target.conversationId && !target.title?.trim() ? 'Donnez un titre à la conversation, ou choisissez-en une.' : null);
    if (problem) return setError(problem);
    setSaving(true);
    setError(null);
    const input: RuleInput = { name: name.trim() || suggestRuleName(cleaned), enabled: initial.enabled ?? true, conditions: cleaned, target, actions, applyToExisting: applyNow };
    try {
      await (ruleId ? client.updateRule(ruleId, input) : client.createRule(input));
      const matched = applyNow ? preview.data?.matchCount : undefined;
      store.toast(`Règle ${ruleId ? 'enregistrée' : 'créée'}${matched ? ` et appliquée à ${plural(matched, 'message', 'messages')}` : ''}`, 'success');
      await store.refreshLabels();
      nav.back();
    } catch (e) {
      setError(errorMessage(e));
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!ruleId) return;
    const ok = await store.confirm({ title: `Supprimer « ${initial.name} » ?`, message: 'Ce que cette règle avait rangé seule perd son libellé. Vos ajouts à la main restent.', confirmLabel: 'Supprimer la règle', danger: true });
    if (!ok || !(await store.attempt(() => client.deleteRule(ruleId), 'Règle supprimée'))) return;
    await store.refreshLabels();
    nav.back();
  };

  const subject = conditions.subject;
  const setSubject = (patch: Partial<SubjectCondition>) => subject && change({ subject: { ...subject, ...patch } });
  const count = preview.data?.matchCount ?? 0;

  return (
    <SectionShell
      title={ruleId ? 'Règle' : 'Nouvelle règle'}
      onBack={() => void leave()}
      action={ruleId ? <IconButton icon="trash" label="Supprimer la règle" onClick={() => void remove()} /> : undefined}
      footer={
        <>
          <span className={`rule-count${error ? ' form-error' : ''}`} role={error ? 'alert' : 'status'}>
            {error ??
              (problems.length > 0
                ? (problems[0] ?? '')
                : preview.status === 'error'
                  ? 'Aperçu indisponible'
                  : preview.data
                    ? `${count === 0 ? 'Aucun message' : plural(count, 'message', 'messages')} pour l'instant`
                    : 'Recherche…')}
          </span>
          <button type="button" className="btn is-primary" disabled={saving} onClick={() => void save()}>
            {saving ? 'Un instant…' : ruleId ? 'Enregistrer' : 'Créer la règle'}
          </button>
        </>
      }
    >
      <p className="rule-live" aria-live="polite">
        <Sentence parts={ruleSentence({ conditions: cleaned, target, actions }, ctx)} />
      </p>

      <h2 className="settings-title">Quand un message</h2>
      <div className="settings-group">
        {active.length > 1 ? (
          <div className="rule-match">
            <Segmented
              label="Combinaison des conditions"
              compact
              value={conditions.match}
              options={[
                { value: 'all', label: 'Toutes les conditions' },
                { value: 'any', label: 'Une au moins' },
              ]}
              onChange={(match) => change({ match })}
            />
          </div>
        ) : null}

        {conditions.participants ? (
          <Block icon="user" label="Interlocuteurs" onRemove={() => drop('participants')}>
            <ParticipantInput value={conditions.participants.values} onChange={(values) => conditions.participants && change({ participants: { ...conditions.participants, values } })} />
            <div className="toggles" role="group" aria-label="Où chercher ces adresses">
              {(
                [
                  ['from', 'Expéditeur'],
                  ['to', 'Destinataire'],
                  ['cc', 'Copie'],
                ] as Array<[ParticipantField, string]>
              ).map(([field, text]) => {
                const current = conditions.participants;
                if (!current) return null;
                const on = current.fields.includes(field);
                return (
                  <button
                    key={field}
                    type="button"
                    aria-pressed={on}
                    className={on ? 'is-on' : ''}
                    onClick={() => {
                      const fields = on ? current.fields.filter((f) => f !== field) : [...current.fields, field];
                      if (fields.length > 0) change({ participants: { ...current, fields } });
                    }}
                  >
                    {text}
                  </button>
                );
              })}
            </div>
            {conditions.participants.values.length > 1 ? (
              <Segmented
                label="Un seul ou tous"
                compact
                value={conditions.participants.mode}
                options={[
                  { value: 'any', label: "L'un d'eux suffit" },
                  { value: 'all', label: 'Tous présents' },
                ]}
                onChange={(mode) => conditions.participants && change({ participants: { ...conditions.participants, mode } })}
              />
            ) : null}
          </Block>
        ) : null}

        {subject ? (
          <Block icon="text" label="Sujet" onRemove={() => drop('subject')}>
            <select aria-label="Comparaison du sujet" value={subject.mode} onChange={(e) => setSubject({ mode: e.target.value as SubjectCondition['mode'], threshold: subject.threshold ?? THRESHOLDS.initial })}>
              <option value="variant">ressemble à (variantes comprises)</option>
              <option value="contains">contient</option>
              <option value="equals">est exactement</option>
              <option value="regex">suit l'expression régulière</option>
            </select>
            <input type="text" aria-label="Sujet recherché" value={subject.value} placeholder={subject.mode === 'regex' ? 'facture\\s+n°?\\d+' : 'Appel de fonds'} spellCheck={subject.mode !== 'regex'} autoCapitalize="off" className={subject.mode === 'regex' ? 'is-code' : ''} onChange={(e) => setSubject({ value: e.target.value })} />
            {subject.mode === 'variant' ? (
              <div className="threshold">
                <span>
                  Ressemblance <strong>{Math.round((subject.threshold ?? THRESHOLDS.initial) * 100)} %</strong>
                  <small>{thresholdText(subject.threshold ?? THRESHOLDS.initial)}</small>
                </span>
                <input type="range" min={THRESHOLDS.min} max={THRESHOLDS.max} step={THRESHOLDS.step} value={subject.threshold ?? THRESHOLDS.initial} aria-label="Ressemblance minimale du sujet" onChange={(e) => setSubject({ threshold: Number(e.target.value) })} />
              </div>
            ) : null}
            {subject.mode === 'variant' || subject.mode === 'equals' ? <p className="form-hint">« Re: », « TR: », [étiquettes], accents et majuscules ne comptent pas.</p> : null}
          </Block>
        ) : null}

        {conditions.body ? (
          <Block icon="mail" label="Contenu" onRemove={() => drop('body')}>
            <input type="text" aria-label="Texte recherché dans le message" placeholder="Mots contenus dans le message" value={conditions.body.contains} onChange={(e) => change({ body: { contains: e.target.value } })} />
          </Block>
        ) : null}

        {conditions.accountIds ? (
          <Block icon="at" label="Compte" onRemove={() => drop('accountIds')}>
            <div className="toggles" role="group" aria-label="Comptes concernés">
              {accounts.map((a) => {
                const on = conditions.accountIds?.includes(a.id) ?? false;
                return (
                  <button key={a.id} type="button" aria-pressed={on} className={on ? 'is-on' : ''} style={colorVar(a.color)} onClick={() => change({ accountIds: on ? (conditions.accountIds ?? []).filter((x) => x !== a.id) : [...(conditions.accountIds ?? []), a.id] })}>
                    <span className="account-dot" aria-hidden="true" />
                    {a.label}
                  </button>
                );
              })}
            </div>
          </Block>
        ) : null}

        {conditions.hasAttachment !== undefined ? (
          <Block icon="attach" label="Pièce jointe" onRemove={() => drop('hasAttachment')}>
            <Segmented
              label="Pièce jointe"
              compact
              value={conditions.hasAttachment ? 1 : 0}
              options={[
                { value: 1, label: 'Il y en a une' },
                { value: 0, label: "Il n'y en a pas" },
              ]}
              onChange={(v) => change({ hasAttachment: v === 1 })}
            />
          </Block>
        ) : null}

        {missing.length > 0 ? (
          <div className="rule-add">
            {missing.map((b) => (
              <button key={b.key} type="button" className="pill" onClick={() => change({ [b.key]: structuredClone(EMPTY[b.key]) })}>
                <Icon name="plus" size={15} />
                {b.label}
              </button>
            ))}
          </div>
        ) : null}
      </div>

      <h2 className="settings-title">Alors</h2>
      <div className="settings-group is-padded">
        <Segmented
          label="Destination"
          value={target.kind}
          options={[
            { value: 'label', label: 'Libellé', icon: 'tag' },
            { value: 'conversation', label: 'Conversation', icon: 'layers' },
          ]}
          onChange={(kind) => {
            touched.current = true;
            setTarget(kind === 'label' ? { kind, labelId: labels[0]?.id ?? '', scope: 'conversation' } : { kind, conversationId: null, title: cleaned.subject?.value ?? '' });
          }}
        />
        {target.kind === 'label' ? (
          <>
            <div className="toggles" role="radiogroup" aria-label="Libellé à alimenter">
              {labels.map((l) => (
                <button
                  key={l.id}
                  type="button"
                  role="radio"
                  aria-checked={target.labelId === l.id}
                  className={target.labelId === l.id ? 'is-on' : ''}
                  style={colorVar(l.effectiveColor)}
                  onClick={() => {
                    touched.current = true;
                    setError(null);
                    setTarget({ ...target, labelId: l.id });
                  }}
                >
                  <span className="account-dot" aria-hidden="true" />
                  {l.name}
                </button>
              ))}
              <button type="button" onClick={() => setPicking('label')}>
                <Icon name="plus" size={15} />
                Nouveau
              </button>
            </div>
            <Segmented
              label="Portée"
              compact
              value={target.scope}
              options={[
                { value: 'conversation', label: 'Toute la conversation' },
                { value: 'message', label: 'Le message seul' },
              ]}
              onChange={(scope) => setTarget({ ...target, scope })}
            />
          </>
        ) : (
          <>
            <p className="form-hint">Tous ces messages formeront une seule conversation, même sans lien entre eux.</p>
            {target.conversationId ? (
              <p className="rule-target">« {ctx.conversationTitles[target.conversationId] ?? '…'} »</p>
            ) : (
              <label className="input-row">
                <span>Titre de la nouvelle conversation</span>
                <input type="text" value={target.title ?? ''} maxLength={140} placeholder="Relevés de compteur" onChange={(e) => setTarget({ ...target, title: e.target.value })} />
              </label>
            )}
            <div className="rule-buttons">
              <button type="button" className="btn is-small" onClick={() => setPicking('conversation')}>
                {target.conversationId ? 'En choisir une autre' : 'Choisir une conversation existante'}
              </button>
              {target.conversationId ? (
                <button type="button" className="btn is-small is-quiet" onClick={() => setTarget({ kind: 'conversation', conversationId: null, title: '' })}>
                  En créer une
                </button>
              ) : null}
            </div>
          </>
        )}
        <label className="select-row">
          <span>Priorité</span>
          <select value={actions.setPriority ?? ''} onChange={(e) => setActions((a) => ({ ...a, setPriority: e.target.value === '' ? undefined : (Number(e.target.value) as Priority) }))}>
            <option value="">Ne pas changer</option>
            {([4, 3, 2, 1, 0] as Priority[]).map((p) => (
              <option key={p} value={p}>
                {PRIORITY_NAMES[p]}
              </option>
            ))}
          </select>
        </label>
        <Switch label="Marquer lu" checked={actions.markRead ?? false} onChange={(v) => setActions((a) => ({ ...a, markRead: v || undefined }))} />
        <Switch label="Archiver" hint="Le message ne passe pas par la réception" checked={actions.archive ?? false} onChange={(v) => setActions((a) => ({ ...a, archive: v || undefined }))} />
      </div>

      <h2 className="settings-title">
        {preview.data && problems.length === 0 ? (count === 0 ? 'Aucun message attrapé' : `${plural(count, 'message attrapé', 'messages attrapés')} dans le courrier reçu`) : 'Courrier attrapé'}
      </h2>
      <div className={`settings-group rule-preview${preview.status === 'loading' ? ' is-loading' : ''}`}>
        {preview.status === 'error' ? <p className="form-hint">{preview.error}</p> : null}
        {problems.length > 0 ? <p className="form-hint">Les messages concernés s'affichent ici dès qu'une condition est remplie.</p> : null}
        {preview.data && problems.length === 0 ? (
          <ul>
            {preview.data.sample.map((m) => (
              <li key={m.id}>
                <span>
                  <strong>{m.direction === 'out' ? 'Moi' : displayName(m.from)}</strong>
                  <time>{formatListDate(m.date, 'relative', now)}</time>
                </span>
                <span>
                  <span>{m.subject || '(sans objet)'}</span>
                  {cleaned.subject?.mode === 'variant' ? <small>{Math.round(subjectSimilarity(m.subject, cleaned.subject.value) * 100)} %</small> : null}
                </span>
              </li>
            ))}
            {count > preview.data.sample.length ? <li className="rule-more">et {plural(count - preview.data.sample.length, 'autre', 'autres')}</li> : null}
            {count === 0 ? <li className="rule-more">Rien ne correspond pour l'instant. La règle attrapera les prochains.</li> : null}
          </ul>
        ) : null}
        <Switch label="Appliquer au courrier existant" hint="Sinon, seulement aux messages à venir" checked={applyNow} onChange={setApplyNow} />
      </div>

      <h2 className="settings-title">Nom de la règle</h2>
      <div className="settings-group is-padded">
        <label className="input-row">
          <span className="sr-only">Nom de la règle</span>
          <input type="text" value={name} maxLength={80} placeholder={suggestRuleName(cleaned)} onChange={(e) => setName(e.target.value)} />
        </label>
        {fromMessage ? <p className="form-hint">Règle proposée d'après le message : ajustez ce que vous voulez.</p> : null}
      </div>

      {picking === 'conversation' ? (
        <ConversationPickerSheet
          title="Conversation à alimenter"
          onClose={() => setPicking(null)}
          onPick={(c: ConversationSummary) => {
            touched.current = true;
            setPickedTitle((t) => ({ ...t, [c.id]: c.title }));
            setTarget({ kind: 'conversation', conversationId: c.id });
            setPicking(null);
          }}
        />
      ) : null}
      {picking === 'label' ? <LabelEditorSheet onClose={() => setPicking(null)} onSaved={(l) => setTarget({ kind: 'label', labelId: l.id, scope: 'conversation' })} /> : null}
    </SectionShell>
  );
}

/** Adresses et domaines en pastilles ; un appui sur une pastille élargit l'adresse à tout son domaine. */
function ParticipantInput(props: { value: string[]; onChange: (value: string[]) => void }) {
  const client = useClient();
  const [text, setText] = useState('');
  const [suggestions, setSuggestions] = useState<Address[]>([]);
  const [invalid, setInvalid] = useState(false);
  const original = useRef(new Map<string, string>());

  useEffect(() => {
    const q = text.trim();
    if (!q) return setSuggestions([]);
    let cancelled = false;
    const t = setTimeout(() => {
      client
        .searchContacts(q)
        .then((list) => !cancelled && setSuggestions(list.filter((a) => !props.value.includes(a.address.toLowerCase())).slice(0, 4)))
        .catch(() => {});
    }, 140);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [client, text, props.value]);

  const add = (value: string) => {
    if (!props.value.includes(value)) props.onChange([...props.value, value]);
    setText('');
    setSuggestions([]);
    setInvalid(false);
  };
  const commit = () => {
    if (!text.trim()) return;
    const parsed = parseParticipant(text);
    if (parsed) add(parsed);
    else setInvalid(true);
  };
  const widen = (value: string) => {
    const domain = domainOf(value);
    const next = domain ?? original.current.get(value);
    if (!next) return;
    if (domain) original.current.set(domain, value);
    props.onChange([...new Set(props.value.map((v) => (v === value ? next : v)))]);
  };

  return (
    <>
      <div className={`address-field is-boxed${invalid ? ' is-invalid' : ''}`}>
        {props.value.map((v) => (
          <span key={v} className="address-chip">
            <button type="button" className="address-text" onClick={() => widen(v)} title={v}>
              {participantText(v)}
            </button>
            <button type="button" aria-label={`Retirer ${v}`} onClick={() => props.onChange(props.value.filter((x) => x !== v))}>
              <Icon name="close" size={13} />
            </button>
          </span>
        ))}
        <input
          type="text"
          inputMode="email"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          aria-label="Ajouter une adresse ou un domaine"
          placeholder={props.value.length === 0 ? 'Nom, adresse ou exemple.fr' : 'Ajouter'}
          value={text}
          onChange={(e) => {
            setInvalid(false);
            if (/[,;\s]$/.test(e.target.value) && parseParticipant(e.target.value)) add(parseParticipant(e.target.value) ?? '');
            else setText(e.target.value);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              const first = suggestions[0];
              if (first && !parseParticipant(text)) add(first.address.toLowerCase());
              else commit();
            } else if (e.key === 'Backspace' && !text) props.onChange(props.value.slice(0, -1));
          }}
          onBlur={() => setTimeout(commit, 150)}
        />
        {suggestions.length > 0 ? (
          <ul className="suggestions" role="listbox" aria-label="Contacts suggérés">
            {suggestions.map((s) => (
              <li key={s.address}>
                <button type="button" role="option" aria-selected="false" onMouseDown={(e) => e.preventDefault()} onClick={() => add(s.address.toLowerCase())}>
                  <strong>{displayName(s)}</strong>
                  <small>{s.address}</small>
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      {invalid ? (
        <p className="form-error" role="alert">
          Écrivez une adresse complète ou un domaine, comme exemple.fr.
        </p>
      ) : props.value.some((v) => domainOf(v)) ? (
        <p className="form-hint">Touchez une adresse pour l'élargir à tout son domaine.</p>
      ) : null}
    </>
  );
}
