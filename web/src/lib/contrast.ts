/** Contraste (WCAG) et encres lisibles, pour les lignes dont l'utilisateur choisit les couleurs. */

type Rgb = [number, number, number];

function rgb(hex: string): Rgb {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function hex([r, g, b]: Rgb): string {
  return `#${[r, g, b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
}

export function luminance(color: string): number {
  const [r, g, b] = rgb(color).map((v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/** Mélange de deux couleurs ; `amount` = part de `a`, de 0 à 1. */
export function mix(a: string, b: string, amount: number): string {
  const [x, y] = [rgb(a), rgb(b)];
  return hex([0, 1, 2].map((i) => (x[i] ?? 0) * amount + (y[i] ?? 0) * (1 - amount)) as Rgb);
}

/** Contraste minimal conseillé pour du texte courant. */
export const MIN_CONTRAST = 4.5;

/** Entre noir et blanc, l'un des deux dépasse toujours 4,5 quel que soit le fond. */
const DARK_INK = '#000000';
const LIGHT_INK = '#ffffff';

export function bestInk(background: string): string {
  return contrast(DARK_INK, background) >= contrast(LIGHT_INK, background) ? DARK_INK : LIGHT_INK;
}

/** Première teinte assez contrastée en partant de `color` et en allant vers l'encre la plus lisible sur ce fond. */
export function readableOn(color: string, background: string, min = MIN_CONTRAST): string {
  const ink = bestInk(background);
  for (let amount = 1; amount > 0; amount -= 0.05) {
    const candidate = mix(color, ink, amount);
    if (contrast(candidate, background) >= min) return candidate;
  }
  return ink;
}

/** Trois encres (forte, courante, discrète) lisibles sur un fond choisi par l'utilisateur. */
export function inksOn(background: string): { ink: string; ink2: string; ink3: string } {
  const ink = bestInk(background);
  return {
    ink: readableOn(mix(ink, background, 0.94), background),
    ink2: readableOn(mix(ink, background, 0.84), background),
    ink3: readableOn(mix(ink, background, 0.62), background),
  };
}

export type ThemeName = 'light' | 'dark';
export type RowState = 'unread' | 'read';

/** Couleurs des lignes quand rien n'est choisi ; doivent suivre styles/base.css et layout.css. */
export const THEME_ROW: Record<ThemeName, Record<RowState, { subject: string; background: string }>> = {
  light: { unread: { subject: '#18212d', background: '#ffffff' }, read: { subject: '#4b5666', background: '#f6f7f9' } },
  dark: { unread: { subject: '#e9edf2', background: '#171d25' }, read: { subject: '#b3bcc8', background: '#11171e' } },
};
