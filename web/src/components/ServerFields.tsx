/** Réglages avancés de connexion, partagés par l'ajout et la modification d'un compte. */
import type { Security, ServerEndpoint } from '@courrier/shared';
import { SECURITY_NAMES, withSecurity } from '../lib/account-form';
import type { ServerForm } from '../lib/account-form';
import { Switch } from './ui';

function Endpoint(props: { kind: 'imap' | 'smtp'; title: string; value: ServerEndpoint; onChange: (value: ServerEndpoint) => void }) {
  const { value: v, onChange } = props;
  return (
    <fieldset className="endpoint">
      <legend>{props.title}</legend>
      <label className="input-row endpoint-host">
        <span>Serveur</span>
        <input type="text" inputMode="url" autoCapitalize="off" spellCheck={false} value={v.host} placeholder={`${props.kind}.exemple.fr`} onChange={(e) => onChange({ ...v, host: e.target.value })} />
      </label>
      <label className="input-row">
        <span>Port</span>
        <input type="text" inputMode="numeric" value={v.port || ''} onChange={(e) => onChange({ ...v, port: Number(e.target.value.replace(/\D/g, '').slice(0, 5)) })} />
      </label>
      <label className="input-row">
        <span>Sécurité</span>
        <select value={v.security} onChange={(e) => onChange(withSecurity(props.kind, v, e.target.value as Security))}>
          {(Object.keys(SECURITY_NAMES) as Security[]).map((s) => (
            <option key={s} value={s}>
              {SECURITY_NAMES[s]}
            </option>
          ))}
        </select>
      </label>
      {v.security === 'none' ? <p className="form-warning">Sans chiffrement, votre mot de passe circule en clair. À réserver à un serveur de votre réseau local.</p> : null}
    </fieldset>
  );
}

export function ServerFields(props: { value: ServerForm; onChange: (value: ServerForm) => void }) {
  const { value: v, onChange } = props;
  const selfSigned = !!(v.imap.allowInvalidCert || v.smtp.allowInvalidCert);
  return (
    <div className="server-fields">
      <label className="input-row">
        <span>Identifiant de connexion</span>
        <input type="text" autoCapitalize="off" autoComplete="off" spellCheck={false} value={v.username} onChange={(e) => onChange({ ...v, username: e.target.value })} />
      </label>
      <Endpoint kind="imap" title="Réception (IMAP)" value={v.imap} onChange={(imap) => onChange({ ...v, imap })} />
      <Endpoint kind="smtp" title="Envoi (SMTP)" value={v.smtp} onChange={(smtp) => onChange({ ...v, smtp })} />
      <Switch
        label="Accepter un certificat auto-signé"
        hint="Pour un serveur que vous hébergez vous-même"
        checked={selfSigned}
        onChange={(on) => onChange({ ...v, imap: { ...v.imap, allowInvalidCert: on || undefined }, smtp: { ...v.smtp, allowInvalidCert: on || undefined } })}
      />
      {selfSigned ? (
        <p className="form-warning">L'identité du serveur n'est plus vérifiée : quelqu'un placé sur le trajet pourrait se faire passer pour lui et lire votre mot de passe.</p>
      ) : null}
    </div>
  );
}
