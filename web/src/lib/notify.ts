/** Politique de notification mise en mots, et scénario d'exemple calculé avec la vraie décision de `shared/`. */
import { resolveNotification } from '@courrier/shared';
import type { NotificationSettings, NotifyOverride, NotifyPolicy, Priority } from '@courrier/shared';

/** Effet d'une politique, en quelques mots. */
export function policyText(p: NotifyPolicy): string {
  if (!p.enabled) return 'Aucune notification';
  const parts = [p.sound ? 'Sonne' : 'Silencieuse'];
  if (p.persistent) parts.push("reste affichée jusqu'à votre geste");
  if (p.bypassQuietHours) parts.push('même pendant les heures de silence');
  return parts.join(', ');
}

export type Outcome = 'sound' | 'silent' | 'none';
export const OUTCOME_NAMES: Record<Outcome, string> = { sound: 'sonne', silent: 'sans son', none: 'rien' };

export function outcome(settings: NotificationSettings, priority: Priority, minutes: number, override: NotifyOverride | null = null): Outcome {
  const result = resolveNotification({ priority, labelOverrides: [{ priority, notify: override }], muted: false, settings, localMinutes: minutes });
  return !result.notify ? 'none' : result.policy.sound ? 'sound' : 'silent';
}

export function minutesOf(time: string): number {
  const [h = 0, m = 0] = time.split(':').map(Number);
  return h * 60 + m;
}

const clock = (minutes: number): string => {
  const m = ((minutes % 1440) + 1440) % 1440;
  return m % 60 === 0 ? `${Math.floor(m / 60)} h` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}`;
};

/** Deux moments parlants : un hors des heures de silence, l'autre au milieu. */
export function exampleMoments(settings: NotificationSettings): { day: { minutes: number; text: string }; night: { minutes: number; text: string } | null } {
  const { enabled, start, end } = settings.quietHours;
  const from = minutesOf(start);
  const length = (minutesOf(end) - from + 1440) % 1440;
  if (!enabled || length === 0) return { day: { minutes: 900, text: '15 h' }, night: null };
  const night = (from + Math.min(90, Math.floor(length / 2))) % 1440;
  const quiet = (m: number) => (m - from + 1440) % 1440 < length;
  const day = [900, 600, 1200, 180].find((m) => !quiet(m)) ?? (from + length) % 1440;
  return { day: { minutes: day, text: clock(day) }, night: { minutes: night, text: clock(night) } };
}
