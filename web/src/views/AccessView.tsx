/** Accès à l'instance : premier lancement, connexion, et reprise d'une session expirée par-dessus l'écran en cours. */
import { useState } from 'react';
import type { FormEvent } from 'react';
import { Icon } from '../components/Icon';
import { useApp, useStore } from '../state/context';

const MIN_LENGTH = 8;

function PasswordField(props: { label: string; value: string; onChange: (value: string) => void; autoComplete: string; autoFocus?: boolean }) {
  const [shown, setShown] = useState(false);
  return (
    <label className="input-row">
      <span>{props.label}</span>
      <span className="input-with-button">
        <input
          type={shown ? 'text' : 'password'}
          autoComplete={props.autoComplete}
          autoCapitalize="off"
          spellCheck={false}
          value={props.value}
          autoFocus={props.autoFocus}
          onChange={(e) => props.onChange(e.target.value)}
        />
        <button type="button" aria-pressed={shown} aria-label={shown ? 'Masquer le mot de passe' : 'Afficher le mot de passe'} onClick={() => setShown((s) => !s)}>
          <Icon name="eye" />
        </button>
      </span>
    </label>
  );
}

export { PasswordField };

export function AccessView() {
  const store = useStore();
  const locked = useApp((s) => s.locked);
  const demo = useApp((s) => s.demo);
  const setup = useApp((s) => !s.locked && (s.auth?.setupRequired ?? false));
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (setup && password.length < MIN_LENGTH) return setError(`Choisissez au moins ${MIN_LENGTH} caractères.`);
    if (setup && password !== again) return setError('Les deux saisies sont différentes.');
    setBusy(true);
    setError(null);
    const failure = await store.authenticate(password);
    if (failure === null) return;
    setError(failure);
    setBusy(false);
  };

  return (
    <form className="access" onSubmit={(e) => void submit(e)} aria-label={setup ? 'Premier lancement' : 'Connexion'}>
      <h1>{locked ? 'Reconnectez-vous' : setup ? 'Bienvenue dans Courrier' : 'Courrier'}</h1>
      <p>
        {locked
          ? "Votre session a expiré. L'écran en cours vous attend, avec le texte que vous étiez en train d'écrire."
          : setup
            ? 'Cette instance est à vous seul. Choisissez le mot de passe qui en protège l’accès : il est distinct de ceux de vos comptes de courrier.'
            : "Entrez le mot de passe d'accès à cette instance."}
      </p>
      <input type="text" name="username" autoComplete="username" value="courrier" readOnly hidden />
      <PasswordField label="Mot de passe d'accès" value={password} onChange={setPassword} autoComplete={setup ? 'new-password' : 'current-password'} autoFocus />
      {setup ? <PasswordField label="Le même, une seconde fois" value={again} onChange={setAgain} autoComplete="new-password" /> : null}
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}
      <button type="submit" className="btn is-primary" disabled={busy || !password}>
        {busy ? 'Un instant…' : setup ? 'Définir et continuer' : 'Se connecter'}
      </button>
      {demo ? <p className="form-hint">Démonstration : n'importe quel mot de passe convient, sauf « faux ».</p> : null}
    </form>
  );
}
