/** Édition de la présentation : retour en arrière, préréglages. Logique pure, sans interface. */
import { MAX_PRESETS, MAX_PRESET_NAME, findPreset, lookOf, lookPatch, sameLook } from '@courrier/shared';
import type { DisplayPreset, DisplaySettings, RowLine } from '@courrier/shared';

/** Les modifications rapprochées d'un même réglage (curseur, couleur) ne comptent que pour une étape. */
const COALESCE_MS = 900;
const MAX_STEPS = 50;

export class LookHistory {
  /** Valeurs d'avant, des seuls champs modifiés. */
  private steps: Array<Partial<DisplaySettings>> = [];
  private last: { key: string; at: number } | null = null;

  get size(): number {
    return this.steps.length;
  }

  record(before: DisplaySettings, patch: Partial<DisplaySettings>, now: number): void {
    const key = Object.keys(patch).sort().join();
    const merged = this.last !== null && this.last.key === key && now - this.last.at < COALESCE_MS;
    this.last = { key, at: now };
    if (merged) return;
    // L'ordre déduit de `senderFirst` devient explicite : un champ absent ne saurait être rétabli.
    const full: DisplaySettings = { ...before, lineOrder: lookOf(before).lineOrder };
    this.steps.push(Object.fromEntries(Object.keys(patch).map((k) => [k, full[k as keyof DisplaySettings]])));
    if (this.steps.length > MAX_STEPS) this.steps.shift();
  }

  undo(): Partial<DisplaySettings> | undefined {
    this.last = null;
    return this.steps.pop();
  }
}

export function isModified(display: DisplaySettings): boolean {
  const preset = findPreset(display);
  return !preset || !sameLook(lookOf(display), preset.look);
}

export function isBuiltin(display: DisplaySettings, id = display.presetId): boolean {
  return !display.presets.some((p) => p.id === id);
}

/** Nom libre : « Classique 2 » si « Classique » est pris. */
export function freeName(base: string, taken: string[]): string {
  const used = new Set(taken.map((n) => n.toLowerCase()));
  if (!used.has(base.toLowerCase())) return base;
  for (let i = 2; ; i++) if (!used.has(`${base} ${i}`.toLowerCase())) return `${base} ${i}`;
}

/** Message d'erreur, ou null si le nom convient. */
export function nameProblem(name: string, others: string[]): string | null {
  const text = name.trim();
  if (!text) return 'Donnez-lui un nom.';
  if (text.length > MAX_PRESET_NAME) return `${MAX_PRESET_NAME} caractères au plus.`;
  if (others.some((o) => o.toLowerCase() === text.toLowerCase())) return 'Ce nom est déjà pris.';
  return null;
}

export function saveAs(display: DisplaySettings, id: string, name: string): Partial<DisplaySettings> {
  const preset: DisplayPreset = { id, name: name.trim(), look: lookOf(display) };
  return { presets: [...display.presets, preset], presetId: id };
}

export const canSaveMore = (display: DisplaySettings): boolean => display.presets.length < MAX_PRESETS;

/** Enregistre la présentation actuelle dans le préréglage dont elle part. */
export function overwrite(display: DisplaySettings): Partial<DisplaySettings> {
  return { presets: display.presets.map((p) => (p.id === display.presetId ? { ...p, look: lookOf(display) } : p)) };
}

export function rename(display: DisplaySettings, id: string, name: string): Partial<DisplaySettings> {
  return { presets: display.presets.map((p) => (p.id === id ? { ...p, name: name.trim() } : p)) };
}

/** Supprime un préréglage. S'il est en service, la présentation reste telle quelle, rattachée à « Courrier ». */
export function remove(display: DisplaySettings, id: string): Partial<DisplaySettings> {
  return { presets: display.presets.filter((p) => p.id !== id), ...(display.presetId === id ? { presetId: 'courrier' } : {}) };
}

export function applyPreset(preset: DisplayPreset): Partial<DisplaySettings> {
  return lookPatch(preset.look, preset.id);
}

export function moveLine(order: RowLine[], line: RowLine, to: number): RowLine[] {
  const rest = order.filter((l) => l !== line);
  rest.splice(Math.max(0, Math.min(rest.length, to)), 0, line);
  return rest;
}
