/** Variables CSS d'une couleur de conversation ou de libellé, et de l'encre lisible posée dessus. */
import type { CSSProperties } from 'react';
import { readableTextColor } from '@courrier/shared';

export function colorVar(color: string): CSSProperties {
  return { ['--c' as string]: color, ['--c-ink' as string]: isHexColor(color) ? readableTextColor(color) : '#ffffff' } as CSSProperties;
}

export function isHexColor(value: string): boolean {
  return /^#[0-9a-fA-F]{6}$/.test(value);
}
