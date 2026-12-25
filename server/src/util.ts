import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import type { Address, Id, IsoDate } from '@courrier/shared';

/** Identifiant opaque, court et sûr dans une URL. */
export function newId(): Id {
  return randomBytes(12).toString('base64url');
}

export function toIso(ms: number | Date): IsoDate {
  return new Date(ms).toISOString();
}

export function parseJson<T>(text: string | null | undefined, fallback: T): T {
  if (text === null || text === undefined || text === '') return fallback;
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}

/**
 * Efface un fichier ou un dossier sans jamais échouer. Sous Windows, un antivirus ou une lecture en cours peut le retenir
 * un moment : ce ménage ne doit pas faire croire, par exemple, qu'un envoi a échoué. Vrai si c'est fait.
 */
export function removeQuietly(target: string): boolean {
  try {
    fs.rmSync(target, { recursive: true, force: true, maxRetries: 2, retryDelay: 50 });
    return true;
  } catch {
    return false;
  }
}

/** Renomme, en insistant un peu quand un antivirus retient le fichier tout juste écrit (Windows). */
export async function renameWithRetry(from: string, to: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (err) {
      const code = (err as { code?: string }).code ?? '';
      if (attempt >= 6 || !['EPERM', 'EACCES', 'EBUSY'].includes(code)) throw err;
      await sleep(50 * attempt);
    }
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Attente écourtée par l'annulation du signal ; ne rejette jamais. */
export function pauseUnless(signal: AbortSignal, ms: number): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done);
  });
}

/** Rejette si la promesse n'aboutit pas dans le délai. */
export function withTimeout<T>(promise: Promise<T>, ms: number, label = 'Délai dépassé'): Promise<T> {
  let timer: NodeJS.Timeout;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(label) as Error & { code?: string };
      err.code = 'ETIMEDOUT';
      reject(err);
    }, ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer)) as Promise<T>;
}

/** Message d'erreur lisible, sans jamais sérialiser l'objet complet (qui peut contenir des secrets). */
export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return typeof err === 'string' ? err : 'Erreur inconnue';
}

export function cleanAddress(a: { name?: string | null; address?: string | null } | null | undefined): Address | null {
  const address = (a?.address ?? '').trim();
  if (!address) return null;
  const name = (a?.name ?? '').trim();
  return name && name.toLowerCase() !== address.toLowerCase() ? { name, address } : { address };
}

export function cleanAddresses(list: Array<{ name?: string | null; address?: string | null }> | null | undefined): Address[] {
  const out: Address[] = [];
  for (const a of list ?? []) {
    const c = cleanAddress(a);
    if (c) out.push(c);
  }
  return out;
}

/** « <abc@x> » → « abc@x ». */
export function stripAngles(id: string | null | undefined): string | null {
  const s = (id ?? '').trim().replace(/^<+/, '').replace(/>+$/, '').trim();
  return s || null;
}

/** Extrait les identifiants de message d'un en-tête References / In-Reply-To. */
export function parseMessageIds(header: string | null | undefined): string[] {
  const out: string[] = [];
  const text = header ?? '';
  const re = /<([^<>\s]+)>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m[1] && !out.includes(m[1])) out.push(m[1]);
  }
  return out;
}

/** Compacte une liste d'UID en ensemble IMAP : [1,2,3,7] → « 1:3,7 ». */
export function compactUids(uids: number[]): string {
  const sorted = [...new Set(uids)].sort((a, b) => a - b);
  const parts: string[] = [];
  let start: number | null = null;
  let prev: number | null = null;
  for (const u of sorted) {
    if (start === null || prev === null) {
      start = prev = u;
    } else if (u === prev + 1) {
      prev = u;
    } else {
      parts.push(start === prev ? `${start}` : `${start}:${prev}`);
      start = prev = u;
    }
  }
  if (start !== null && prev !== null) parts.push(start === prev ? `${start}` : `${start}:${prev}`);
  return parts.join(',');
}

export function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

export function encodeCursor(value: unknown): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

export function decodeCursor<T>(cursor: string | undefined | null): T | null {
  if (!cursor) return null;
  try {
    return JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as T;
  } catch {
    return null;
  }
}

export function clampLimit(raw: unknown, def = 50, max = 200): number {
  const n = typeof raw === 'string' ? parseInt(raw, 10) : typeof raw === 'number' ? raw : NaN;
  if (!Number.isFinite(n) || n <= 0) return def;
  return Math.min(max, Math.floor(n));
}
