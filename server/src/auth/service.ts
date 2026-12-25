import { randomBytes } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import type { Db } from '../db/index';
import { deleteMeta, getMeta, setMeta } from '../db/index';
import { forbidden, invalid, rateLimited, unauthorized } from '../errors';
import { hashPassword, sha256Hex, verifyPassword } from './crypto';

export const SESSION_COOKIE = 'courrier_sid';
const SESSION_TTL_MS = 30 * 24 * 3600 * 1000;
const MAX_FAILURES = 5;
const FAILURE_WINDOW_MS = 10 * 60 * 1000;
const MAX_GLOBAL_FAILURES = 40;

/** Identité établie pour une requête. */
export interface AuthIdentity {
  kind: 'session' | 'token';
  /** Portées accordées ; une session a toutes les portées. */
  scopes: Array<'read' | 'write'>;
  /** Jeton utilisé, le cas échéant. */
  tokenId?: string;
}

/** Autre moyen d'authentification (ex. jetons d'API) : renvoie une identité ou null. */
export type Authenticator = (request: FastifyRequest) => AuthIdentity | null | Promise<AuthIdentity | null>;

interface Attempts {
  count: number;
  firstAt: number;
}

export class AuthService {
  private readonly failures = new Map<string, Attempts>();
  private globalFailures: Attempts = { count: 0, firstAt: 0 };
  private readonly authenticators: Authenticator[] = [];

  constructor(
    private readonly db: Db,
    private readonly now: () => number = Date.now,
  ) {}

  isSetup(): boolean {
    return getMeta(this.db, 'password_hash') !== null;
  }

  /** Ajoute un moyen d'authentification (jetons d'API…), essayé après le cookie de session. */
  addAuthenticator(fn: Authenticator): void {
    this.authenticators.push(fn);
  }

  getAuthenticators(): readonly Authenticator[] {
    return this.authenticators;
  }

  private validatePassword(password: unknown): string {
    if (typeof password !== 'string' || password.length < 8) {
      throw invalid('Le mot de passe doit contenir au moins 8 caractères.');
    }
    if (password.length > 512) throw invalid('Mot de passe trop long.');
    return password;
  }

  async setPassword(password: unknown): Promise<void> {
    const pw = this.validatePassword(password);
    setMeta(this.db, 'password_hash', await hashPassword(pw));
  }

  /** Premier mot de passe : ne remplace jamais un mot de passe défini entre-temps par une autre requête. */
  async setup(password: unknown): Promise<void> {
    const hash = await hashPassword(this.validatePassword(password));
    if (this.isSetup()) throw forbidden("Le mot de passe d'accès est déjà défini.");
    setMeta(this.db, 'password_hash', hash);
  }

  /** Impose le mot de passe fourni par l'environnement (COURRIER_PASSWORD). */
  async enforcePassword(password: string): Promise<void> {
    const stored = getMeta(this.db, 'password_hash');
    if (stored && (await verifyPassword(password, stored))) return;
    await this.setPassword(password);
    this.db.prepare('DELETE FROM sessions').run();
  }

  clearPassword(): void {
    deleteMeta(this.db, 'password_hash');
    this.db.prepare('DELETE FROM sessions').run();
  }

  private blockedFor(key: string): number {
    const now = this.now();
    const a = this.failures.get(key);
    if (a && now - a.firstAt > FAILURE_WINDOW_MS) this.failures.delete(key);
    if (now - this.globalFailures.firstAt > FAILURE_WINDOW_MS) this.globalFailures = { count: 0, firstAt: now };
    const cur = this.failures.get(key);
    if (cur && cur.count >= MAX_FAILURES) return cur.firstAt + FAILURE_WINDOW_MS - now;
    if (this.globalFailures.count >= MAX_GLOBAL_FAILURES) return this.globalFailures.firstAt + FAILURE_WINDOW_MS - now;
    return 0;
  }

  private recordFailure(key: string): void {
    const now = this.now();
    const a = this.failures.get(key);
    if (a) a.count++;
    else this.failures.set(key, { count: 1, firstAt: now });
    if (this.globalFailures.count === 0) this.globalFailures.firstAt = now;
    this.globalFailures.count++;
    // Borne la mémoire en cas de balayage d'adresses.
    if (this.failures.size > 5000) {
      for (const [k, v] of this.failures) if (now - v.firstAt > FAILURE_WINDOW_MS) this.failures.delete(k);
    }
  }

  /** Vérifie le mot de passe, avec limitation des tentatives par adresse cliente. */
  async login(password: unknown, clientKey: string): Promise<void> {
    const wait = this.blockedFor(clientKey);
    if (wait > 0) {
      throw rateLimited(`Trop de tentatives. Réessayez dans ${Math.max(1, Math.ceil(wait / 60000))} min.`);
    }
    const stored = getMeta(this.db, 'password_hash');
    if (!stored) throw invalid("Aucun mot de passe d'accès n'est encore défini.");
    // Compté d'avance : des essais lancés tous ensemble passeraient sinon avant le premier échec.
    this.recordFailure(clientKey);
    const ok = typeof password === 'string' && password.length <= 512 && (await verifyPassword(password, stored));
    if (!ok) throw unauthorized('Mot de passe incorrect.');
    this.failures.delete(clientKey);
    this.globalFailures.count = Math.max(0, this.globalFailures.count - 1);
  }

  createSession(userAgent?: string): string {
    const token = randomBytes(32).toString('base64url');
    const now = this.now();
    this.db
      .prepare('INSERT INTO sessions (id_hash, created_at, expires_at, user_agent) VALUES (?, ?, ?, ?)')
      .run(sha256Hex(token), new Date(now).toISOString(), new Date(now + SESSION_TTL_MS).toISOString(), (userAgent ?? '').slice(0, 300) || null);
    return token;
  }

  /** Vrai si le jeton correspond à une session valide ; prolonge la session à l'usage. */
  validateSession(token: string | undefined): boolean {
    if (!token) return false;
    const hash = sha256Hex(token);
    const row = this.db.prepare('SELECT expires_at FROM sessions WHERE id_hash = ?').get(hash) as { expires_at: string } | undefined;
    if (!row) return false;
    const now = this.now();
    const expires = Date.parse(row.expires_at);
    if (!(expires > now)) {
      this.db.prepare('DELETE FROM sessions WHERE id_hash = ?').run(hash);
      return false;
    }
    if (expires - now < SESSION_TTL_MS / 2) {
      this.db.prepare('UPDATE sessions SET expires_at = ? WHERE id_hash = ?').run(new Date(now + SESSION_TTL_MS).toISOString(), hash);
    }
    return true;
  }

  destroySession(token: string | undefined): void {
    if (token) this.db.prepare('DELETE FROM sessions WHERE id_hash = ?').run(sha256Hex(token));
  }

  purgeExpiredSessions(): void {
    this.db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(new Date(this.now()).toISOString());
  }

  sessionMaxAgeSeconds(): number {
    return Math.floor(SESSION_TTL_MS / 1000);
  }
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? '').split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    const name = part.slice(0, eq).trim();
    if (!name) continue;
    try {
      out[name] = decodeURIComponent(part.slice(eq + 1).trim());
    } catch {
      out[name] = part.slice(eq + 1).trim();
    }
  }
  return out;
}
