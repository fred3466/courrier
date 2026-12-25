import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { BUILTIN_PRESETS, DEFAULT_SETTINGS } from '@courrier/shared';
import { SecretBox } from '../src/auth/crypto';
import { openDatabase } from '../src/db/index';
import { testConfig, TestServer } from './helpers';

let s: TestServer | undefined;
afterEach(async () => {
  await s?.stop();
  s = undefined;
});

describe('base', () => {
  it('les migrations donnent exactement docs/schema.sql', () => {
    const dump = (db: Database.Database): unknown[] => db.prepare("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name").all();
    const reference = new Database(':memory:');
    reference.exec(fs.readFileSync(path.join(__dirname, '../../docs/schema.sql'), 'utf8'));
    expect(dump(openDatabase(':memory:'))).toEqual(dump(reference));
  });
});

describe('accès', () => {
  it('premier lancement, session, déconnexion', async () => {
    s = await TestServer.start();
    const anonymous = { headers: { cookie: '' } };
    expect((await s.call('GET', '/auth/status', undefined, anonymous)).body).toMatchObject({ setupRequired: false, authenticated: false });
    expect((await s.call('GET', '/settings', undefined, anonymous))).toMatchObject({ status: 401, body: { error: { code: 'unauthorized' } } });
    expect((await s.call('GET', '/auth/status')).body.authenticated).toBe(true);
    expect((await s.call('POST', '/auth/setup', { password: 'autre-mot-de-passe' }, anonymous)).status).toBe(403);
    expect((await s.call('POST', '/auth/logout')).status).toBe(204);
    expect((await s.call('GET', '/settings')).status).toBe(401);
  });

  it('exige l’en-tête anti-CSRF et pose un cookie strict', async () => {
    s = await TestServer.start();
    expect((await s.call('PATCH', '/settings', {}, { headers: { 'x-requested-with': '' } })).status).toBe(403);
    const r = await s.call('POST', '/auth/login', { password: 'motdepasse' }, { headers: { 'x-forwarded-proto': 'https' } });
    expect(String(r.headers['set-cookie'])).toMatch(/HttpOnly; SameSite=Strict; Secure/);
  });

  it('limite les tentatives', async () => {
    s = await TestServer.start();
    const codes: number[] = [];
    for (let i = 0; i < 6; i++) codes.push((await s.call('POST', '/auth/login', { password: 'faux' })).status);
    expect(codes).toEqual([401, 401, 401, 401, 401, 429]);
    expect((await s.call('POST', '/auth/login', { password: 'motdepasse' })).status).toBe(429);
  });

  it('impose COURRIER_PASSWORD', async () => {
    s = await TestServer.start(testConfig({ password: 'motdepasse' }));
    expect((await s.call('GET', '/settings')).status).toBe(200);
  });

  it('chiffre les secrets et détecte une altération', () => {
    const box = new SecretBox(Buffer.alloc(32, 7));
    const enc = box.encrypt('été');
    expect(enc).not.toContain('été');
    expect(box.decrypt(enc)).toBe('été');
    expect(() => new SecretBox(Buffer.alloc(32, 8)).decrypt(enc)).toThrow();
  });
});

describe('réglages, erreurs, interface, temps réel', () => {
  it('fusionne et valide les réglages', async () => {
    s = await TestServer.start();
    expect(await s.ok('GET', '/settings')).toEqual(DEFAULT_SETTINGS);
    const next = await s.ok('PATCH', '/settings', { display: { density: 'compact' } });
    expect(next.display).toMatchObject({ density: 'compact', theme: 'system' });
    expect((await s.call('PATCH', '/settings', { heat: { recencyWeight: 3 } })).status).toBe(400);
  });

  it('enregistre, valide et supprime la présentation des listes', async () => {
    s = await TestServer.start();
    const look = BUILTIN_PRESETS[1]!.look;
    const presets = [{ id: 'p1', name: 'La mienne', look }];
    await s.ok('PATCH', '/settings', { display: { ...look, presetId: 'p1', presets } });
    expect((await s.ok('GET', '/settings')).display).toMatchObject({ presetId: 'p1', presets, accountTab: 'addressFolder' });
    const back = await s.ok('PATCH', '/settings', { display: { presets: [], rowColors: { dark: { unread: { subject: null } } } } });
    expect(back.display.presets).toEqual([]);
    expect(back.display.rowColors.dark.unread).toEqual({ ...look.rowColors.dark.unread, subject: null });
    for (const bad of [{ lineOrder: ['subject'] }, { rowColors: { dark: { read: { subject: 'red' } } } }, { textScale: { who: 9 } }, { accountTab: 'x' }, { presets: [{ id: 'a', name: '', look }] }]) {
      expect((await s.call('PATCH', '/settings', { display: bad })).status).toBe(400);
    }
  });

  it('répond toujours au format ApiErrorBody', async () => {
    s = await TestServer.start();
    expect((await s.call('GET', '/inconnu')).body.error.code).toBe('not_found');
    expect((await s.call('GET', '/messages/absent')).status).toBe(404);
    expect((await s.call('POST', '/drafts/prepare', undefined, { payload: '{oups', headers: { 'content-type': 'application/json' } })).body.error.code).toBe('invalid');
  });

  it('sert l’interface avec repli SPA', async () => {
    const config = testConfig();
    config.webDir = path.join(config.dataDir, 'web');
    fs.mkdirSync(path.join(config.webDir, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(config.webDir, 'index.html'), '<html>Courrier</html>');
    fs.writeFileSync(path.join(config.webDir, 'assets/a.js'), 'x');
    s = await TestServer.start(config);
    for (const url of ['/', '/c/abc']) {
      const r = await s.app.inject(url);
      expect([r.statusCode, r.body]).toEqual([200, '<html>Courrier</html>']);
      expect(r.headers['content-security-policy']).toContain("script-src 'self'");
    }
    expect((await s.app.inject('/assets/a.js')).headers['cache-control']).toContain('immutable');
    expect((await s.app.inject('/assets/absent.js')).statusCode).toBe(404);
  });

  it('diffuse les événements en SSE', async () => {
    s = await TestServer.start();
    const srv = s;
    await srv.app.listen({ port: 0, host: '127.0.0.1' });
    const { port } = srv.app.server.address() as AddressInfo;
    const data = await new Promise<string>((resolve, reject) => {
      http.get({ port, host: '127.0.0.1', path: '/api/v1/events', headers: { cookie: srv.cookie } }, (res) => {
        expect(res.headers['content-type']).toContain('text/event-stream');
        let text = '';
        res.on('data', (c: Buffer) => {
          text += c.toString();
          if (text.includes(': ok') && !text.includes('data:')) srv.app.ctx.bus.publish({ type: 'draft.removed', id: 'x' });
          if (text.includes('data:')) resolve(text);
        });
        res.on('error', () => {});
      }).on('error', reject);
    });
    expect(data).toContain('data: {"type":"draft.removed","id":"x"}\n\n');
  });
});
