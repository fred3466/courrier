import { DEFAULT_SETTINGS, displayErrors, mergeSettings, type Settings } from '@courrier/shared';
import type { Db } from '../db/index';
import { invalid } from '../errors';
import { parseJson } from '../util';

const SECTIONS = ['display', 'heat', 'notifications', 'sync'] as const;

/** Réglages utilisateur : valeurs par défaut de shared/ + surcharges stockées par section. */
export class SettingsService {
  private cache: Settings | null = null;

  constructor(private readonly db: Db) {}

  get(): Settings {
    if (this.cache) return this.cache;
    let settings: Settings = structuredClone(DEFAULT_SETTINGS);
    const rows = this.db.prepare('SELECT key, value_json FROM settings').all() as Array<{ key: string; value_json: string }>;
    for (const row of rows) {
      if (!(SECTIONS as readonly string[]).includes(row.key)) continue;
      settings = mergeSettings(settings, { [row.key]: parseJson<unknown>(row.value_json, {}) });
    }
    this.cache = settings;
    return settings;
  }

  update(patch: unknown): Settings {
    if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) throw invalid('Réglages invalides.');
    const next = mergeSettings(this.get(), patch);
    validate(next);
    const upsert = this.db.prepare(
      'INSERT INTO settings (key, value_json) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json',
    );
    this.db.transaction(() => {
      for (const section of SECTIONS) upsert.run(section, JSON.stringify(next[section]));
    })();
    this.cache = next;
    return next;
  }
}

function isNumberIn(v: unknown, min: number, max: number): boolean {
  return typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
}

const HHMM = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

function isPolicy(p: unknown): boolean {
  if (!p || typeof p !== 'object') return false;
  const o = p as Record<string, unknown>;
  return ['enabled', 'sound', 'persistent', 'bypassQuietHours'].every((k) => typeof o[k] === 'boolean') && ['low', 'normal', 'high'].includes(o.urgency as string);
}

function validate(s: Settings): void {
  const errors: string[] = [];
  if (!isNumberIn(s.display.fontScale, 0.5, 2)) errors.push("Échelle du texte invalide.");
  if (![0, 1, 2, 3].includes(s.display.previewLines)) errors.push("Nombre de lignes d'aperçu invalide.");
  if (!['heat', 'date', 'priority'].includes(s.display.defaultSort)) errors.push('Tri par défaut invalide.');
  const look = displayErrors(s.display);
  if (look.length) errors.push(`Présentation des listes invalide (${look.join(', ')}).`);
  for (const k of ['recencyWeight', 'unreadWeight', 'viewsWeight', 'priorityWeight'] as const) {
    if (!isNumberIn(s.heat[k], 0, 1)) errors.push(`Poids « ${k} » invalide (entre 0 et 1).`);
  }
  if (!isNumberIn(s.heat.recencyHalfLifeHours, 0.1, 24 * 365)) errors.push('Demi-vie de fraîcheur invalide.');
  if (!isNumberIn(s.heat.viewsHalfLifeDays, 0.1, 3650)) errors.push('Demi-vie des consultations invalide.');
  if (!Array.isArray(s.notifications.byPriority) || s.notifications.byPriority.length !== 5) {
    errors.push('Les politiques de notification doivent couvrir les 5 priorités.');
  }
  else if (!s.notifications.byPriority.every(isPolicy)) errors.push('Politique de notification invalide.');
  const quiet = s.notifications.quietHours;
  if (typeof quiet?.enabled !== 'boolean' || !HHMM.test(quiet.start) || !HHMM.test(quiet.end)) errors.push('Heures de silence invalides (format HH:MM).');
  if (typeof s.notifications.onlyInbox !== 'boolean') errors.push('Réglage « réception seulement » invalide.');
  if (!isNumberIn(s.sync.pollMinutes, 1, 24 * 60)) errors.push('Intervalle de relève invalide.');
  if (!isNumberIn(s.sync.defaultSyncDays, 0, 36500)) errors.push("Profondeur d'historique invalide.");
  if (errors.length) throw invalid(errors.join(' '), errors);
}
