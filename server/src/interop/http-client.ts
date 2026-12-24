/** Appels sortants vers les logiciels de l'utilisateur : délai court, aucune redirection suivie, réponse bornée. */
import { invalid } from '../errors';
import type { Dict } from '../http/validate';
import { reqString } from '../http/validate';

export interface CallResult {
  ok: boolean;
  status?: number;
  error?: string;
  /** Corps de la réponse, si demandé et dans la limite. */
  text?: string;
}

const NETWORK_ERRORS: Record<string, string> = {
  ECONNREFUSED: 'Connexion refusée.',
  ENOTFOUND: 'Adresse introuvable.',
  EAI_AGAIN: 'Adresse introuvable.',
  ECONNRESET: 'Connexion interrompue.',
  UND_ERR_SOCKET: 'Connexion interrompue.',
  EHOSTUNREACH: 'Machine injoignable.',
  ENETUNREACH: 'Réseau injoignable.',
};

async function readLimited(res: Response, max: number): Promise<string | undefined> {
  if (!res.body) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const part of res.body as unknown as AsyncIterable<Uint8Array>) {
    size += part.length;
    if (size > max) return undefined; // Quitter la boucle annule le flux.
    chunks.push(part);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** Ne rejette jamais. Le délai couvre la connexion et la lecture de la réponse. */
export async function postJson(url: string, body: string, headers: Record<string, string>, options: { timeoutMs: number; readMax?: number; signal?: AbortSignal }): Promise<CallResult> {
  const timeout = AbortSignal.timeout(options.timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'POST',
      body,
      redirect: 'manual',
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'User-Agent': 'Courrier', ...headers },
      signal: options.signal ? AbortSignal.any([timeout, options.signal]) : timeout,
    });
    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel();
      return { ok: false, status: res.status, error: `Redirection non suivie (${res.status}) : indiquez l'adresse finale.` };
    }
    let text: string | undefined;
    if (options.readMax) text = await readLimited(res, options.readMax);
    else await res.body?.cancel();
    return { ok: res.ok, status: res.status, ...(res.ok ? {} : { error: `Réponse ${res.status}.` }), ...(text !== undefined ? { text } : {}) };
  } catch (err) {
    if (timeout.aborted) return { ok: false, error: `Pas de réponse en ${Math.max(1, Math.round(options.timeoutMs / 1000))} s.` };
    if (options.signal?.aborted) return { ok: false, error: 'Envoi interrompu.' };
    const cause = (err as { cause?: { code?: string; message?: string } }).cause;
    const known = NETWORK_ERRORS[cause?.code ?? ''];
    return { ok: false, error: known ?? `Appel impossible : ${(cause?.message || (err as Error).message || 'erreur inconnue').slice(0, 200)}` };
  }
}

/** Adresse saisie par l'utilisateur : http(s), sans identifiants (ils finiraient dans des journaux). Le réseau local est permis. */
export function httpUrl(o: Dict, key: string, label = 'adresse'): string {
  const value = reqString(o, key, label, 2000);
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw invalid(`Champ « ${label} » invalide : adresse complète attendue (https://…).`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw invalid(`Champ « ${label} » invalide : adresse http ou https attendue.`);
  if (url.username || url.password) throw invalid(`Champ « ${label} » : retirez l'identifiant et le mot de passe de l'adresse.`);
  return url.href;
}
