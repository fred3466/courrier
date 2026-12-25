/**
 * Ajout de compte assisté : adresse, mot de passe (avec l'aide du fournisseur), vérification, identité,
 * puis première synchronisation. Sert aussi d'écran d'accueil tant qu'aucun compte n'existe.
 */
import { Fragment, useEffect, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { PALETTE } from '@courrier/shared';
import type { Account, ConnectionTestResult, DiscoverResult } from '@courrier/shared';
import { ApiError, errorMessage } from '../api/errors';
import { Icon } from '../components/Icon';
import { ServerFields } from '../components/ServerFields';
import { IconButton, Segmented, Swatches } from '../components/ui';
import { HISTORY_OPTIONS, buildAccountInput, describeEndpoint, explainTest, formProblem, serverFormOf, suggestDisplayName, suggestLabel, firstOtherServer } from '../lib/account-form';
import type { ServerForm } from '../lib/account-form';
import { frenchSpaces } from '../lib/format';
import { colorVar } from '../lib/color';
import { useApp, useClient, useNav, useStore } from '../state/context';
import { PasswordField } from './AccessView';

type Step = 'email' | 'secret' | 'identity' | 'sync';
const STEPS: Step[] = ['email', 'secret', 'identity', 'sync'];

/** Rend cliquables les adresses citées dans les étapes d'aide. */
export function linkify(text: string): ReactNode {
  return frenchSpaces(text).split(/(https?:\/\/[^\s)»]+)/).map((part, i) =>
    i % 2 === 1 ? (
      <a key={i} href={part} target="_blank" rel="noopener noreferrer">
        {part.replace(/^https?:\/\//, '')}
      </a>
    ) : (
      <Fragment key={i}>{part}</Fragment>
    ),
  );
}

export function AccountWizard({ welcome = false }: { welcome?: boolean }) {
  const client = useClient();
  const store = useStore();
  const nav = useNav();
  const accounts = useApp((s) => s.accounts);
  const defaultDays = useApp((s) => s.settings.sync.defaultSyncDays);
  const [step, setStep] = useState<Step>('email');
  const [email, setEmail] = useState('');
  const [found, setFound] = useState<DiscoverResult | null>(null);
  const [form, setForm] = useState<ServerForm | null>(null);
  const [choice, setChoice] = useState(0);
  const [advanced, setAdvanced] = useState(false);
  const [password, setPassword] = useState('');
  const [test, setTest] = useState<ConnectionTestResult | null>(null);
  const [displayName, setDisplayName] = useState('');
  const [label, setLabel] = useState('');
  const [color, setColor] = useState(() => PALETTE.find((c) => !accounts.some((a) => a.color === c)) ?? '#2563eb');
  const [days, setDays] = useState(defaultDays);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<Account | null>(null);
  const live = useApp((s) => s.accounts.find((a) => a.id === created?.id)) ?? created;
  const scroller = useRef<HTMLDivElement>(null);

  useEffect(() => {
    scroller.current?.scrollTo(0, 0);
  }, [step]);

  // Le verdict s'affiche sous le mot de passe : on l'amène à l'écran.
  const checks = useRef<HTMLUListElement>(null);
  useEffect(() => {
    if (test) checks.current?.scrollIntoView({ block: 'nearest' });
  }, [test]);

  const quit = () => (welcome ? store.finishOnboarding() : nav.back());
  const goBack = () => {
    setError(null);
    if (step === 'secret') setStep('email');
    else if (step === 'identity') setStep('secret');
    else quit();
  };

  const guard = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const discover = () =>
    guard(async () => {
      const address = email.trim();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) throw new ApiError('invalid', 'Écrivez une adresse complète, comme camille@exemple.fr.');
      const result = await client.discoverAccount(address);
      // Même adresse, autre serveur : permis (courrier réparti entre deux MX). On propose alors le premier qui manque.
      const taken = accounts.filter((a) => a.email.toLowerCase() === address.toLowerCase()).map((a) => a.imap.host);
      const free = firstOtherServer(result, taken);
      if (taken.length > 0 && free < 0) throw new ApiError('conflict', 'Ce compte est déjà dans Courrier.');
      const other = taken.length > 0 && free > 0 ? result.alternatives?.[free - (result.imap ? 1 : 0)] : undefined;
      setFound(result);
      setForm({ ...serverFormOf(result), ...(other ? { imap: { ...other.imap }, smtp: { ...other.smtp } } : {}) });
      setChoice(other ? free : 0);
      setTest(null);
      setAdvanced(!result.imap?.host || !result.smtp?.host);
      setLabel(other?.label ?? suggestLabel(result.email, result.providerName));
      setDisplayName((n) => n || accounts[0]?.displayName || suggestDisplayName(result.email));
      setStep('secret');
    });

  const input = () => {
    if (!found || !form) throw new ApiError('invalid', 'Recommencez depuis le début.');
    return buildAccountInput({ found, form, password, displayName, label, color, syncDays: days });
  };

  const verify = () =>
    guard(async () => {
      if (!form) return;
      const problem = formProblem(form);
      if (problem) {
        setAdvanced(true);
        throw new ApiError('invalid', problem);
      }
      setTest(null);
      const result = await client.testAccount(input());
      setTest(result);
      if (result.imap.ok && result.smtp.ok) setStep('identity');
    });

  const create = () =>
    guard(async () => {
      if (!displayName.trim()) throw new ApiError('invalid', 'Indiquez le nom que verront vos correspondants.');
      setCreated(await client.createAccount(input()));
      await store.refreshAccounts();
      setStep('sync');
    });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (step === 'email') void discover();
    else if (step === 'secret') void verify();
    else if (step === 'identity') void create();
    else quit();
  };

  const options = found && found.imap && found.smtp ? [{ label: found.providerName ?? 'Configuration proposée', imap: found.imap, smtp: found.smtp }, ...(found.alternatives ?? [])] : (found?.alternatives ?? []);
  const oauth = found?.authKind === 'oauth2';
  const progress = live?.status.progress;
  const failed = live && ['error', 'auth-error', 'offline'].includes(live.status.state);
  const done = live && live.status.state === 'idle';

  return (
    <section className="view wizard" aria-label="Ajouter un compte">
      <header className="topbar">
        {step === 'email' && welcome ? null : step === 'sync' ? null : <IconButton icon="back" label="Retour" onClick={goBack} />}
        <div className="topbar-title">
          <h1>{welcome && step === 'email' ? 'Courrier' : 'Ajouter un compte'}</h1>
        </div>
        <span className="wizard-steps" role="img" aria-label={`Étape ${STEPS.indexOf(step) + 1} sur 4`}>
          {STEPS.map((s, i) => (
            <span key={s} className={i <= STEPS.indexOf(step) ? 'is-on' : ''} />
          ))}
        </span>
      </header>
      <form className="wizard-form" onSubmit={submit}>
        <div className="scroll wizard-scroll" ref={scroller}>
          {step === 'email' ? (
            <>
              <h2>{welcome ? 'Commençons par votre première adresse' : 'Quelle adresse ajouter ?'}</h2>
              <p>Courrier cherche seul les serveurs de votre fournisseur. Vos autres comptes viendront ensuite se réunir dans la même réception.</p>
              <label className="input-row">
                <span>Adresse e-mail</span>
                <input type="email" inputMode="email" autoComplete="email" autoCapitalize="off" spellCheck={false} autoFocus placeholder="camille@exemple.fr" value={email} onChange={(e) => setEmail(e.target.value)} />
              </label>
            </>
          ) : null}

          {step === 'secret' && found && form ? (
            <>
              <h2>{found.email}</h2>
              <div className="found">
                <Icon name={found.confidence === 'low' ? 'info' : 'check'} />
                <div>
                  <strong>{found.providerName ? `${found.providerName} reconnu` : found.confidence === 'low' ? 'Réglages à confirmer' : 'Serveurs trouvés'}</strong>
                  <small>Réception : {describeEndpoint(form.imap)}</small>
                  <small>Envoi : {describeEndpoint(form.smtp)}</small>
                </div>
              </div>
              {(found.warnings ?? []).map((w) => (
                <p key={w} className="form-warning">
                  {frenchSpaces(w)}
                </p>
              ))}
              {options.length > 1 ? (
                <fieldset className="choices">
                  <legend>Quelle configuration utiliser ?</legend>
                  {options.map((o, i) => (
                    <label key={i} className={choice === i ? 'is-on' : ''}>
                      <input
                        type="radio"
                        name="configuration"
                        checked={choice === i}
                        onChange={() => {
                          setChoice(i);
                          setTest(null);
                          setForm({ ...form, imap: { ...o.imap }, smtp: { ...o.smtp } });
                        }}
                      />
                      <span>
                        <strong>{o.label}</strong>
                        <small>
                          Réception {o.imap.host}, envoi {o.smtp.host} (port {o.smtp.port})
                        </small>
                      </span>
                    </label>
                  ))}
                </fieldset>
              ) : null}
              {found.help ? (
                <div className="help">
                  <h3>{found.help.title}</h3>
                  <ol>
                    {found.help.steps.map((s) => (
                      <li key={s}>{linkify(s)}</li>
                    ))}
                  </ol>
                  {found.help.url ? (
                    <a className="btn" href={found.help.url} target="_blank" rel="noopener noreferrer">
                      <Icon name="link" size={18} />
                      Ouvrir la page du fournisseur
                    </a>
                  ) : null}
                </div>
              ) : null}
              <PasswordField
                label={found.authKind === 'app-password' ? "Mot de passe d'application" : 'Mot de passe de ce compte'}
                value={password}
                onChange={(v) => {
                  setPassword(v);
                  setTest(null);
                }}
                autoComplete="off"
              />
              <p className="form-hint">Il est chiffré sur votre serveur et ne sert qu'à relever et envoyer ce courrier.</p>
              {test ? (
                <ul className="checks" role="alert" ref={checks}>
                  {explainTest(test, { authKind: found.authKind, providerName: found.providerName }).map((line) => (
                    <li key={line.title} className={line.ok ? 'is-ok' : 'is-ko'}>
                      <Icon name={line.ok ? 'check' : 'alert'} size={18} />
                      <span>
                        <strong>{frenchSpaces(line.title)}</strong>
                        {line.advice ? <small>{frenchSpaces(line.advice)}</small> : null}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : null}
              <details className="more" open={advanced} onToggle={(e) => setAdvanced(e.currentTarget.open)}>
                <summary>Réglages avancés</summary>
                <ServerFields
                  value={form}
                  onChange={(next) => {
                    setForm(next);
                    setTest(null);
                  }}
                />
              </details>
            </>
          ) : null}

          {step === 'identity' ? (
            <>
              <h2>Connexion réussie</h2>
              <p>Dernière étape : comment ce compte se présente, à vous et à vos correspondants.</p>
              <label className="input-row">
                <span>Votre nom, vu par vos correspondants</span>
                <input type="text" autoComplete="name" value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder="Camille Martin" maxLength={80} />
              </label>
              <label className="input-row">
                <span>Nom court dans Courrier</span>
                <input type="text" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Perso, Pro…" maxLength={24} />
              </label>
              <div className="input-row">
                <span>Couleur du compte</span>
                <Swatches label="Couleur du compte" value={color} onChange={setColor} />
              </div>
              <div className="input-row">
                <span>Courrier déjà reçu à récupérer</span>
                <Segmented<number> label="Historique" value={days} options={HISTORY_OPTIONS} onChange={setDays} />
                <p className="form-hint">Modifiable plus tard. Les nouveaux messages arrivent dans tous les cas.</p>
              </div>
            </>
          ) : null}

          {step === 'sync' && live ? (
            <div className="wizard-sync" style={colorVar(live.color)}>
              <span className="wizard-badge">
                <Icon name={failed ? 'alert' : done ? 'check' : 'refresh'} size={30} />
              </span>
              <h2>{failed ? 'La synchronisation a échoué' : done ? `${live.label} est prêt` : `Récupération du courrier de ${live.label}`}</h2>
              <p role="status">
                {failed
                  ? (live.status.error ?? 'Le serveur ne répond pas.')
                  : progress && progress.total > 0 && !done
                    ? `${progress.done} messages sur ${progress.total}${progress.folder ? `, dossier « ${progress.folder} »` : ''}`
                    : done
                      ? 'Votre courrier est là. Les nouveaux messages arriveront tout seuls.'
                      : 'Lecture des dossiers…'}
              </p>
              {failed ? null : (
                <span className="progress" aria-hidden="true">
                  <span style={{ width: done ? '100%' : progress && progress.total > 0 ? `${Math.max(4, (progress.done / progress.total) * 100)}%` : '4%' }} />
                </span>
              )}
              {done || failed ? null : <p className="form-hint">Vous pouvez déjà ouvrir la réception : elle se remplit au fur et à mesure.</p>}
            </div>
          ) : null}

          {error ? (
            <p className="form-error" role="alert">
              {error}
            </p>
          ) : null}
        </div>
        <footer className="form-foot">
          {step === 'email' && welcome ? (
            <button type="button" className="btn is-quiet" onClick={quit}>
              Plus tard
            </button>
          ) : null}
          {step === 'sync' && failed && live ? (
            <button type="button" className="btn" onClick={() => void store.attempt(() => client.syncAccount(live.id))}>
              Réessayer
            </button>
          ) : null}
          <button type="submit" className="btn is-primary" disabled={busy || (step === 'secret' && (!password || oauth))}>
            {step === 'email' ? (busy ? 'Recherche des serveurs…' : 'Continuer') : null}
            {step === 'secret' ? (busy ? 'Vérification…' : 'Vérifier la connexion') : null}
            {step === 'identity' ? (busy ? 'Ajout en cours…' : 'Ajouter ce compte') : null}
            {step === 'sync' ? (welcome ? 'Ouvrir ma réception' : 'Terminer') : null}
          </button>
        </footer>
      </form>
    </section>
  );
}
