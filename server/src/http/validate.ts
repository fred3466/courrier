/** Lecture prudente des corps et paramètres de requête. */
import type { Address } from '@courrier/shared';
import { invalid } from '../errors';

export type Dict = Record<string, unknown>;

export function asObject(body: unknown): Dict {
  if (body === null || body === undefined) return {};
  if (typeof body !== 'object' || Array.isArray(body)) throw invalid('Corps de requête invalide : objet JSON attendu.');
  return body as Dict;
}

export function optString(o: Dict, key: string, label = key, max = 10_000): string | undefined {
  const v = o[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'string') throw invalid(`Champ « ${label} » invalide.`);
  if (v.length > max) throw invalid(`Champ « ${label} » trop long.`);
  return v;
}

export function reqString(o: Dict, key: string, label = key, max = 10_000): string {
  const v = optString(o, key, label, max)?.trim();
  if (!v) throw invalid(`Champ « ${label} » obligatoire.`);
  return v;
}

export function optBool(o: Dict, key: string, label = key): boolean | undefined {
  const v = o[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'boolean') throw invalid(`Champ « ${label} » invalide.`);
  return v;
}

export function optInt(o: Dict, key: string, min: number, max: number, label = key): number | undefined {
  const v = o[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) throw invalid(`Champ « ${label} » invalide.`);
  return v;
}

export function optEnum<T extends string>(o: Dict, key: string, values: readonly T[], label = key): T | undefined {
  const v = o[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'string' || !(values as readonly string[]).includes(v)) throw invalid(`Champ « ${label} » invalide.`);
  return v as T;
}

const HEX = /^#[0-9a-f]{6}$/i;

export function optColor(o: Dict, key: string, label = 'couleur'): string | undefined {
  const v = optString(o, key, label);
  if (v === undefined) return undefined;
  if (!HEX.test(v)) throw invalid(`Champ « ${label} » invalide (format #rrggbb attendu).`);
  return v.toLowerCase();
}

/** Liste d'adresses ; refuse les retours à la ligne (injection d'en-têtes) et les doublons. */
export function addressList(o: Dict, key: string, label = key): Address[] {
  const v = o[key];
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw invalid(`Champ « ${label} » invalide.`);
  if (v.length > 500) throw invalid('Trop de destinataires.');
  const out: Address[] = [];
  const seen = new Set<string>();
  for (const item of v) {
    const a = asObject(item);
    const address = (optString(a, 'address', label, 320) ?? '').trim();
    const name = (optString(a, 'name', label, 300) ?? '').replace(/[\r\n]+/g, ' ').trim();
    if (!address) continue;
    if (/[\r\n<>]/.test(address)) throw invalid(`Adresse invalide : ${address.replace(/[\r\n]+/g, ' ')}`);
    if (seen.has(address.toLowerCase())) continue;
    seen.add(address.toLowerCase());
    out.push(name ? { name, address } : { address });
  }
  return out;
}

const EMAIL = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;.]+$/;

export function isEmail(value: string): boolean {
  return EMAIL.test(value) || /^[^\s@<>,;]+@localhost$/.test(value);
}

/** Valeur unique d'un paramètre d'URL. */
export function queryString(query: unknown, key: string): string | undefined {
  const v = (query as Dict | null | undefined)?.[key];
  const one = Array.isArray(v) ? v[0] : v;
  return typeof one === 'string' && one !== '' ? one : undefined;
}
