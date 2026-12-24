/** Jetons d'API : montrés une fois, stockés hachés. */
import { randomBytes } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import type { ApiToken, Id } from '@courrier/shared';
import { sha256Hex } from '../auth/crypto';
import type { AuthIdentity } from '../auth/service';
import type { AppContext } from '../context';
import { prep } from '../db/index';
import { invalid, notFound } from '../errors';
import { asObject, reqString } from '../http/validate';
import { newId, parseJson, toIso } from '../util';

const PREFIX = 'courrier_';
/** Dernier usage noté au plus une fois par minute. */
const TOUCH_MS = 60_000;

interface TokenRow {
  id: Id;
  name: string;
  scopes_json: string;
  created_at: string;
  last_used_at: string | null;
}

export class TokenService {
  constructor(private readonly ctx: AppContext) {
    ctx.auth.addAuthenticator((request) => this.authenticate(request));
  }

  private authenticate(request: FastifyRequest): AuthIdentity | null {
    const token = /^bearer\s+(\S+)\s*$/i.exec(request.headers.authorization ?? '')?.[1];
    if (!token?.startsWith(PREFIX)) return null;
    const row = prep(this.ctx.db, 'SELECT * FROM api_tokens WHERE token_hash = ?').get(sha256Hex(token)) as TokenRow | undefined;
    if (!row) return null;
    const now = this.ctx.now();
    if (!row.last_used_at || now - Date.parse(row.last_used_at) > TOUCH_MS) prep(this.ctx.db, 'UPDATE api_tokens SET last_used_at = ? WHERE id = ?').run(toIso(now), row.id);
    return { kind: 'token', scopes: parseJson<AuthIdentity['scopes']>(row.scopes_json, []), tokenId: row.id };
  }

  private toToken(r: TokenRow): ApiToken {
    return { id: r.id, name: r.name, scopes: parseJson(r.scopes_json, []), createdAt: r.created_at, ...(r.last_used_at ? { lastUsedAt: r.last_used_at } : {}) };
  }

  exists(id: Id): boolean {
    return !!prep(this.ctx.db, 'SELECT 1 FROM api_tokens WHERE id = ?').get(id);
  }

  list(): ApiToken[] {
    return (prep(this.ctx.db, 'SELECT * FROM api_tokens ORDER BY created_at, id').all() as TokenRow[]).map((r) => this.toToken(r));
  }

  create(body: unknown): ApiToken {
    const o = asObject(body);
    const name = reqString(o, 'name', 'nom', 100);
    const raw = Array.isArray(o.scopes) ? o.scopes : [];
    if (raw.length === 0 || raw.some((s) => s !== 'read' && s !== 'write')) throw invalid('Portées invalides : « read », « write » ou les deux.');
    // Écrire sans pouvoir lire n'a pas de sens ici : les réponses des modifications contiennent des données.
    const scopes: ApiToken['scopes'] = raw.includes('write') ? ['read', 'write'] : ['read'];
    const token = PREFIX + randomBytes(32).toString('base64url');
    const row: TokenRow = { id: newId(), name, scopes_json: JSON.stringify(scopes), created_at: toIso(this.ctx.now()), last_used_at: null };
    prep(this.ctx.db, 'INSERT INTO api_tokens (id, name, token_hash, scopes_json, created_at) VALUES (?, ?, ?, ?, ?)').run(row.id, name, sha256Hex(token), row.scopes_json, row.created_at);
    return { ...this.toToken(row), token };
  }

  remove(id: Id): void {
    if (prep(this.ctx.db, 'DELETE FROM api_tokens WHERE id = ?').run(id).changes === 0) throw notFound('Jeton');
  }
}
