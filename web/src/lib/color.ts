/** Variables CSS d'une couleur de conversation ou de libellé. */
import type { CSSProperties } from 'react';

export function colorVar(color: string): CSSProperties {
  return { ['--c' as string]: color } as CSSProperties;
}

export function isHexColor(value: string): boolean {
  return /^#[0-9a-fA-F]{6}$/.test(value);
}
