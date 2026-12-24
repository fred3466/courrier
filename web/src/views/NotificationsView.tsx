/** Priorités et notifications : ce que fait le téléphone selon la priorité, les heures de silence, et cet appareil. */
import { useCallback, useEffect, useState } from 'react';
import { DEFAULT_SETTINGS, PRIORITY_NAMES } from '@courrier/shared';
import type { NotificationSettings, NotifyOverride, NotifyPolicy, Priority } from '@courrier/shared';
import { errorMessage } from '../api/errors';
import { Icon } from '../components/Icon';
import { PriorityBadge, Segmented, Switch } from '../components/ui';
import { OUTCOME_NAMES, exampleMoments, outcome, policyText } from '../lib/notify';
import type { Outcome } from '../lib/notify';
import { disablePush, enablePush, readPushState } from '../lib/push';
import type { PushState } from '../lib/push';
import { useApp, useClient, useStore } from '../state/context';
import { SectionShell } from './SectionShell';

const LEVELS: Priority[] = [4, 3, 2, 1, 0];

function OutcomeMark({ value }: { value: Outcome }) {
  return (
    <span className={`outcome is-${value}`}>
      <Icon name={value === 'none' ? 'bellOff' : 'bell'} size={15} filled={value === 'sound'} />
      {OUTCOME_NAMES[value]}
    </span>
  );
}

/** Interrupteurs d'une politique ; partagés avec la surcharge d'un libellé. */
export function PolicyFields({ value, onChange }: { value: NotifyPolicy; onChange: (patch: Partial<NotifyPolicy>) => void }) {
  return (
    <>
      <Switch label="Notifier" checked={value.enabled} onChange={(enabled) => onChange({ enabled })} />
      {value.enabled ? (
        <>
          <Switch label="Avec un son" checked={value.sound} onChange={(sound) => onChange({ sound, urgency: sound ? 'high' : 'normal' })} />
          <Switch label="Rester affichée" hint="Jusqu'à ce que vous l'ouvriez ou l'écartiez" checked={value.persistent} onChange={(persistent) => onChange({ persistent })} />
          <Switch label="Passer outre les heures de silence" checked={value.bypassQuietHours} onChange={(bypassQuietHours) => onChange({ bypassQuietHours })} />
        </>
      ) : null}
    </>
  );
}

/** Surcharge d'un libellé : suit la priorité, jamais, ou sur mesure. */
export function NotifyOverrideFields(props: { value: NotifyOverride | null; priority: Priority; onChange: (value: NotifyOverride | null) => void }) {
  const base = useApp((s) => s.settings.notifications.byPriority[props.priority]);
  const mode = props.value === null ? 'inherit' : props.value.enabled === false && Object.keys(props.value).length === 1 ? 'never' : 'custom';
  const policy = { ...base, ...props.value };
  return (
    <>
      <Segmented
        label="Notifications de ce libellé"
        value={mode}
        options={[
          { value: 'inherit', label: 'Sa priorité' },
          { value: 'never', label: 'Jamais' },
          { value: 'custom', label: 'Sur mesure' },
        ]}
        onChange={(m) => props.onChange(m === 'inherit' ? null : m === 'never' ? { enabled: false } : { ...base, enabled: true })}
      />
      {mode === 'custom' ? <PolicyFields value={policy} onChange={(patch) => props.onChange({ ...policy, ...patch })} /> : null}
      <p className="form-hint">
        {policyText(policy)}
        {mode === 'inherit' ? `, comme toute priorité ${PRIORITY_NAMES[props.priority].toLowerCase()}.` : '.'}
      </p>
    </>
  );
}

export function NotificationsView() {
  const store = useStore();
  const settings = useApp((s) => s.settings.notifications);
  const [open, setOpen] = useState<Priority | null>(null);
  const set = (patch: Partial<NotificationSettings>) => store.updateSettings({ notifications: patch });
  const setPolicy = (level: Priority, patch: Partial<NotifyPolicy>) =>
    set({ byPriority: settings.byPriority.map((p, i) => (i === level ? { ...p, ...patch } : p)) as NotificationSettings['byPriority'] });
  const { day, night } = exampleMoments(settings);

  return (
    <SectionShell
      title="Notifications"
      action={
        <button type="button" className="btn is-quiet is-small" onClick={() => store.updateSettings({ notifications: DEFAULT_SETTINGS.notifications })}>
          Réinitialiser
        </button>
      }
    >
      <table className="preview outcomes">
        <caption>Un message arrive. Votre téléphone :</caption>
        <thead>
          <tr>
            <th scope="col">Priorité</th>
            <th scope="col">à {day.text}</th>
            {night ? <th scope="col">à {night.text}</th> : null}
          </tr>
        </thead>
        <tbody>
          {LEVELS.map((level) => (
            <tr key={level}>
              <th scope="row">
                <PriorityBadge level={level} withName />
              </th>
              <td>
                <OutcomeMark value={outcome(settings, level, day.minutes)} />
              </td>
              {night ? (
                <td>
                  <OutcomeMark value={outcome(settings, level, night.minutes)} />
                </td>
              ) : null}
            </tr>
          ))}
        </tbody>
      </table>

      <DeviceSection />

      <h2 className="settings-title">Selon la priorité</h2>
      <div className="settings-group">
        {LEVELS.map((level) => (
          <div key={level} className="policy">
            <button type="button" className="policy-head" aria-expanded={open === level} onClick={() => setOpen((o) => (o === level ? null : level))}>
              <span>
                <PriorityBadge level={level} withName />
                <small>{policyText(settings.byPriority[level])}</small>
              </span>
              <Icon name={open === level ? 'chevronUp' : 'chevronDown'} size={18} />
            </button>
            {open === level ? <PolicyFields value={settings.byPriority[level]} onChange={(patch) => setPolicy(level, patch)} /> : null}
          </div>
        ))}
        <p className="form-hint">Un libellé peut faire exception : réglez-le depuis sa fiche.</p>
      </div>

      <h2 className="settings-title">Heures de silence</h2>
      <div className="settings-group">
        <Switch
          label="Ne pas me déranger la nuit"
          hint="Seules les priorités autorisées passent"
          checked={settings.quietHours.enabled}
          onChange={(enabled) => set({ quietHours: { ...settings.quietHours, enabled } })}
        />
        {settings.quietHours.enabled ? (
          <div className="hours">
            <label>
              <span>De</span>
              <input type="time" value={settings.quietHours.start} onChange={(e) => e.target.value && set({ quietHours: { ...settings.quietHours, start: e.target.value } })} />
            </label>
            <label>
              <span>à</span>
              <input type="time" value={settings.quietHours.end} onChange={(e) => e.target.value && set({ quietHours: { ...settings.quietHours, end: e.target.value } })} />
            </label>
          </div>
        ) : null}
        <Switch label="Seulement la réception" hint="Rien pour ce qu'une règle archive, ni pour les autres dossiers" checked={settings.onlyInbox} onChange={(onlyInbox) => set({ onlyInbox })} />
      </div>
    </SectionShell>
  );
}

const DEVICE_TEXT: Record<Exclude<PushState, 'loading'>, { title: string; text: string }> = {
  on: { title: 'Cet appareil est abonné', text: 'Il reçoit les notifications même quand Courrier est fermé.' },
  off: { title: "Cet appareil n'est pas abonné", text: "Abonnez-le pour être prévenu même quand Courrier est fermé. Le navigateur vous demandera l'autorisation." },
  denied: {
    title: 'Notifications bloquées par le navigateur',
    text: "Vous les avez refusées pour ce site, et Courrier ne peut plus le demander. Touchez l'icône à gauche de l'adresse, puis Autorisations, Notifications, Autoriser. Revenez ensuite ici.",
  },
  insecure: { title: 'Une adresse en https est nécessaire', text: 'Les navigateurs réservent les notifications aux connexions chiffrées. Ouvrez Courrier par son adresse https.' },
  unsupported: { title: 'Ce navigateur ne sait pas recevoir de notifications', text: "Installez Courrier sur l'écran d'accueil depuis Chrome, ou utilisez un autre navigateur." },
  server: { title: 'Le serveur n’envoie pas encore de notifications', text: "Tant que Courrier est ouvert, les nouveaux messages s'affichent quand même à l'écran." },
  demo: { title: 'Démonstration', text: "Sur votre instance, c'est ici que vous abonnez ce téléphone. L'essai affiche une notification dans la page." },
};

function DeviceSection() {
  const client = useClient();
  const store = useStore();
  const demo = useApp((s) => s.demo && s.auth?.version.includes('démo') === true);
  const [push, setPush] = useState<{ state: PushState; key: string | null }>({ state: 'loading', key: null });
  const [busy, setBusy] = useState(false);
  const refresh = useCallback(() => void readPushState(client, demo).then(setPush), [client, demo]);

  useEffect(() => {
    refresh();
    // L'autorisation se change hors de la page : on relit au retour.
    const onFocus = () => document.visibilityState === 'visible' && refresh();
    document.addEventListener('visibilitychange', onFocus);
    return () => document.removeEventListener('visibilitychange', onFocus);
  }, [refresh]);

  const act = async (work: () => Promise<void>) => {
    setBusy(true);
    try {
      await work();
    } catch (e) {
      store.toast(errorMessage(e), 'error');
    }
    setBusy(false);
    refresh();
  };
  if (push.state === 'loading') return null;
  const text = DEVICE_TEXT[push.state];
  return (
    <>
      <h2 className="settings-title">Cet appareil</h2>
      <div className="settings-group is-padded">
        <div className={`device is-${push.state}`}>
          <strong>{text.title}</strong>
          <p>{text.text}</p>
        </div>
        {push.state === 'off' || push.state === 'on' || push.state === 'demo' ? (
          <div className="rule-buttons">
            {push.state === 'off' && push.key ? (
              <button
                type="button"
                className="btn is-primary"
                disabled={busy}
                onClick={() =>
                  void act(async () => {
                    const state = await enablePush(client, push.key ?? '');
                    if (state === 'on') store.toast('Cet appareil recevra vos notifications', 'success');
                  })
                }
              >
                Abonner cet appareil
              </button>
            ) : null}
            {push.state === 'on' || push.state === 'demo' ? (
              <button type="button" className="btn" disabled={busy} onClick={() => void act(() => client.testPush(3))}>
                Envoyer un essai
              </button>
            ) : null}
            {push.state === 'on' ? (
              <button type="button" className="btn is-quiet" disabled={busy} onClick={() => void act(() => disablePush(client))}>
                Désabonner
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    </>
  );
}
