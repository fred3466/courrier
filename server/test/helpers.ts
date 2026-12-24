import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance, InjectOptions } from 'fastify';
import type { Account, ServerEvent } from '@courrier/shared';
import { buildApp } from '../src/app';
import { DEFAULT_TUNING, type Config } from '../src/config';
import type { ContextDeps } from '../src/context';
import { PERSO, personalCorpus, PRO, professionalCorpus, type Corpus } from '../src/demo/corpus';
import { FakeImap, FakeSmtp, type FakeImapOptions } from '../src/demo/mail-servers';
import type { NetDeps } from '../src/mail/discover';

export const noNet: NetDeps = {
  resolveMx: async () => [],
  resolveSrv: async () => [],
  hostExists: async () => false,
  fetchText: async () => null,
};

export function testConfig(overrides: Partial<Config> = {}): Config {
  return {
    port: 0, host: '127.0.0.1', demo: false, version: 'test', secret: 'secret-de-test', logLevel: process.env.TEST_LOG ?? 'silent',
    dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'courrier-test-')),
    webDir: '/nulle/part',
    tuning: { ...DEFAULT_TUNING, reconnectBaseMs: 50, reconnectMaxMs: 400, wakeDebounceMs: 20, draftUploadDelayMs: 40, connectTimeoutMs: 4000, overviewThrottleMs: 20, batchSize: 5 },
    ...overrides,
  };
}

export interface Reply<T> {
  status: number;
  body: T;
  headers: Record<string, unknown>;
  raw: Buffer;
}

export class TestServer {
  cookie = '';
  readonly events: ServerEvent[] = [];
  private constructor(readonly app: FastifyInstance, readonly config: Config) {}

  static async start(config = testConfig(), deps: ContextDeps = {}): Promise<TestServer> {
    const app = await buildApp(config, { net: noNet, ...deps });
    const s = new TestServer(app, config);
    app.ctx.bus.subscribe((e) => s.events.push(e));
    app.ctx.sync.start();
    const route = app.ctx.auth.isSetup() ? 'login' : 'setup';
    const res = await app.inject({ method: 'POST', url: `/api/v1/auth/${route}`, payload: { password: 'motdepasse' } });
    s.cookie = String(res.headers['set-cookie']).split(';')[0] ?? '';
    return s;
  }

  async call<T = any>(method: string, url: string, payload?: unknown, extra: InjectOptions = {}): Promise<Reply<T>> {
    const res = await this.app.inject({
      method: method as 'GET', url: `/api/v1${url}`,
      ...(payload !== undefined ? { payload: payload as object } : {}),
      ...extra,
      headers: { cookie: this.cookie, 'x-requested-with': 'courrier', ...(extra.headers ?? {}) },
    });
    let body: unknown = res.body;
    if (String(res.headers['content-type']).includes('application/json') && res.body) body = JSON.parse(res.body);
    return { status: res.statusCode, body: body as T, headers: res.headers, raw: res.rawPayload };
  }

  async ok<T = any>(method: string, url: string, payload?: unknown): Promise<T> {
    const r = await this.call<T>(method, url, payload);
    if (r.status >= 300) throw new Error(`${method} ${url} → ${r.status} ${JSON.stringify(r.body)}`);
    return r.body;
  }

  async stop(): Promise<void> {
    await this.app.close();
    fs.rmSync(this.config.dataDir, { recursive: true, force: true });
  }
}

export interface MailHost {
  imap: FakeImap;
  smtp: FakeSmtp;
  who: typeof PERSO;
}

export async function mailHost(who: typeof PERSO, folders: Corpus, options: Partial<FakeImapOptions> = {}): Promise<MailHost> {
  return {
    who,
    imap: await FakeImap.start({ user: who.email, password: who.password, folders, ...options }),
    smtp: await FakeSmtp.start({ user: who.email, password: who.password }),
  };
}

export async function stopHosts(...hosts: MailHost[]): Promise<void> {
  await Promise.all(hosts.flatMap((h) => [h.imap.stop(), h.smtp.stop()]));
}

export function accountInput(h: MailHost, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    email: h.who.email, displayName: h.who.name, username: h.who.email, password: h.who.password, authKind: 'password',
    imap: { host: '127.0.0.1', port: h.imap.port, security: 'none' },
    smtp: { host: '127.0.0.1', port: h.smtp.port, security: 'none' },
    ...extra,
  };
}

export async function until<T>(what: string, probe: () => T | Promise<T>, ms = 6000): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await probe();
    if (v) return v as NonNullable<T>;
    if (Date.now() > end) throw new Error(`Délai dépassé : ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

export interface World {
  s: TestServer;
  perso: MailHost;
  pro: MailHost;
  persoId: string;
  proId: string;
  stop(): Promise<void>;
}

/** Deux comptes du jeu fictif, entièrement synchronisés. */
export async function world(options: Partial<FakeImapOptions> = {}): Promise<World> {
  const perso = await mailHost(PERSO, personalCorpus(), options);
  const pro = await mailHost(PRO, professionalCorpus(), options);
  const s = await TestServer.start();
  const a = await s.ok<Account>('POST', '/accounts', accountInput(perso, { label: 'Perso', signature: 'Camille' }));
  const b = await s.ok<Account>('POST', '/accounts', accountInput(pro, { label: 'Atelier' }));
  await s.app.ctx.sync.settle();
  await until('extraits', () => (s.app.ctx.db.prepare('SELECT COUNT(*) AS n FROM messages WHERE preview_done = 0').get() as { n: number }).n === 0);
  return {
    s, perso, pro, persoId: a.id, proId: b.id,
    stop: async () => {
      await s.stop();
      await stopHosts(perso, pro);
    },
  };
}
