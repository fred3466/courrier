/** Accès, journaux et courriers hostiles (docs/REVIEW.md, partie 3). */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { decodeTransfer, htmlToText } from '../src/mail/mime';
import { sanitizeMailHtml } from '../src/mail/sanitize';
import { testConfig, TestServer } from './helpers';

let s: TestServer | undefined;
afterEach(async () => {
  await s?.stop();
  s = undefined;
});

describe('courrier fait pour bloquer le serveur', () => {
  const fill = (part: string, size = 400_000): string => part.repeat(Math.floor(size / part.length));
  const hostile: Record<string, string> = {
    'balises jamais fermées': fill('<style '), 'br ouverts': fill('<br '), 'li ouverts': fill('<li '), 'head ouverts': fill('<head>'),
    'url( en style': `<p style="${fill('url(')}">x</p>`, 'url( et espaces': `<style>${fill(`url(${' '.repeat(50)}`)}</style>`, 'guillemets': `<style>${fill('url("')}</style>`,
    'font-face': `<style>${fill('@font-face{')}</style>`, 'commentaires': fill('<!--'), 'espaces': `<style>url(${fill(' ')}</style>`,
  };
  for (const [name, html] of Object.entries(hostile)) {
    it(`${name} : traité en un instant`, () => {
      const start = performance.now();
      htmlToText(html);
      sanitizeMailHtml(html, { allowRemoteImages: false });
      expect(performance.now() - start).toBeLessThan(1500);
    });
  }
  it('espaces en quoted-printable', () => {
    const start = performance.now();
    decodeTransfer(Buffer.from(`${fill(' ')}x`), 'quoted-printable');
    expect(performance.now() - start).toBeLessThan(500);
  });
});

describe('assainissement', () => {
  const clean = (html: string, allowRemoteImages = false): string => sanitizeMailHtml(html, { allowRemoteImages }).html;

  it('garde le texte et la mise en page', () => {
    expect(htmlToText('<head><title>T</title></head><p>Un &amp; deux</p><ul><li>a<li>b</ul><table><tr><td>x</td><td>y</td></tr></table>3 < 4<br>fin')).toBe('Un & deux\n\n• a\n• b\nx y\n\n3 < 4\nfin');
    expect(clean('<style>p{color:red;background:url(https://x.fr/a.png)}</style><p style="margin:0;color:blue">a</p>')).toBe('<style>p{color:red;background:none}</style><p style="margin:0;color:blue">a</p>');
    expect(clean('<style>p{background:url( "https://x.fr/a b.png" )}</style><p>a</p>', true)).toContain('url("https://x.fr/a%20b.png")');
  });

  it('ne laisse passer ni script, ni pixel espion, ni sortie de la feuille de style', () => {
    const attacks = [
      '<script>alert(1)</script>', '<img src=x onerror=alert(1)>', '<svg onload=alert(1)><a xlink:href="javascript:alert(1)">x</a></svg>', '<a href="java&#115;cript:alert(1)">x</a>',
      '<a href=" javascript:alert(1)">x</a>', '<a href="data:text/html,<script>alert(1)</script>">x</a>', '<iframe src="https://espion.fr"></iframe>', '<form action="https://espion.fr"><input name=p></form>',
      '<meta http-equiv=refresh content="0;url=https://espion.fr">', '<base href="https://espion.fr/">', '<link rel=stylesheet href="https://espion.fr/a.css">',
      '<style>@import url(https://espion.fr/a.css);</style>', '<style>@im\\70ort "https://espion.fr/a.css";</style>', '<style></style><img src=x onerror=alert(1)><style></style>',
      '<style><!--</style><img src=x onerror=alert(1)>-->', '<style>p{background:u\\72l(https://espion.fr/p)}</style>', '<p style="background:URL(\'//espion.fr/p\')">x</p>',
      '<p style="background:image-set(\'https://espion.fr/p\' 1x)">x</p>', '<p style="background:/**/url/**/(https://espion.fr/p)">x</p>', '<style>p{content:src("https://espion.fr/p")}</style>',
      '<img srcset="https://espion.fr/p 1x">', '<img src="//espion.fr/p">', '<img src="h\nttps://espion.fr/p">', '<table background="https://espion.fr/p"><tr><td>x</td></tr></table>',
      '<video poster="https://espion.fr/p"></video>', '<style>p{background:url("https://espion.fr/p}</style>', '<math><mtext><table><mglyph><style><img src=x onerror=alert(1)>',
      '<style>p{color:red}</style\n><script>alert(1)</script>', '<style>a{}</style x="</style>"><img src=x onerror=alert(1)>',
    ];
    for (const html of attacks) {
      const out = clean(html);
      expect(out, html).not.toMatch(/<script|onerror|onload|javascript:|<iframe|<form|<input|<meta|<base|<link|<svg|@import/i);
      expect(out.replace(/none\([^)]*\)/g, ''), html).not.toMatch(/espion\.fr/i);
    }
  });
});

describe('accès', () => {
  it('essais simultanés : la limite tient', async () => {
    s = await TestServer.start();
    const { app } = s;
    const tries = await Promise.all(Array.from({ length: 30 }, () => app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { password: 'mauvais-mot' }, remoteAddress: '203.0.113.9' })));
    expect(tries.filter((r) => r.statusCode === 401)).toHaveLength(5);
    expect(tries.filter((r) => r.statusCode === 429)).toHaveLength(25);
  });

  it('derrière un tunnel : l’adresse du visiteur compte, et ne se falsifie pas', async () => {
    s = await TestServer.start();
    const { app } = s;
    const login = (forwarded: string) => app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { password: 'mauvais-mot' }, remoteAddress: '127.0.0.1', headers: { 'x-forwarded-for': forwarded } });
    for (let i = 0; i < 5; i++) expect((await login(`9.9.9.${i}, 100.101.102.103`)).statusCode).toBe(401);
    expect((await login('9.9.9.77, 100.101.102.103')).statusCode).toBe(429);
    expect((await login('100.88.0.1')).statusCode).toBe(401);
    // Requête directe d'Internet : l'en-tête est ignoré.
    const direct = (n: number) => app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { password: 'x' }, remoteAddress: '198.51.100.7', headers: { 'x-forwarded-for': `8.8.8.${n}` } });
    for (let i = 0; i < 5; i++) await direct(i);
    expect((await direct(99)).statusCode).toBe(429);
  });

  it('deux premiers mots de passe à la fois : un seul est retenu', async () => {
    const { buildApp } = await import('../src/app');
    const config = testConfig();
    const app = await buildApp(config);
    const setup = await Promise.all(['premier-mot', 'second-mot'].map((password) => app.inject({ method: 'POST', url: '/api/v1/auth/setup', payload: { password } })));
    expect(setup.map((r) => r.statusCode).sort()).toEqual([204, 403]);
    expect((await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { password: 'x'.repeat(20_000) } })).statusCode).toBe(413);
    await app.close();
    fs.rmSync(config.dataDir, { recursive: true, force: true });
  });

  it('sans identité : aucune route de l’API ne répond, même avec un chemin déguisé', async () => {
    s = await TestServer.start();
    const { app } = s;
    const open = new Set(['GET /api/v1/auth/status', 'POST /api/v1/auth/setup', 'POST /api/v1/auth/login']);
    for (const r of app.ctx.routes) {
      if (open.has(`${r.method} ${r.url}`)) continue;
      const res = await app.inject({ method: r.method as 'GET', url: r.url.replace(/:\w+/g, 'x'), payload: r.method === 'GET' ? undefined : {} });
      expect(res.statusCode, `${r.method} ${r.url}`).toBe(401);
    }
    for (const url of ['/%61pi/v1/accounts', '/api/v1/accounts/', '//api/v1/accounts', '/api/v1/../v1/accounts', '/API/v1/accounts', '/api%2Fv1%2Faccounts']) {
      const res = await app.inject({ method: 'GET', url });
      expect([401, 404], url).toContain(res.statusCode);
      expect(res.body, url).not.toContain('imap');
    }
  });

  it('interface servie avec ses en-têtes, sans sortir de son dossier', async () => {
    const webDir = fs.mkdtempSync(path.join(os.tmpdir(), 'courrier-web-'));
    fs.mkdirSync(path.join(webDir, 'dist', 'assets'), { recursive: true });
    fs.writeFileSync(path.join(webDir, 'dist', 'index.html'), '<!doctype html><script>let a=1</script><p>Courrier</p>');
    fs.writeFileSync(path.join(webDir, 'dist', 'assets', 'app-1.js'), 'export {}');
    fs.writeFileSync(path.join(webDir, 'secret.txt'), 'secret-du-serveur');
    s = await TestServer.start(testConfig({ webDir: path.join(webDir, 'dist') }));
    const { app } = s;
    const page = await app.inject({ url: '/c/abc' });
    expect(page.statusCode).toBe(200);
    const csp = String(page.headers['content-security-policy']);
    for (const rule of ["default-src 'self'", "frame-ancestors 'none'", "object-src 'none'", "base-uri 'none'"]) expect(csp).toContain(rule);
    expect(/script-src ([^;]*)/.exec(csp)?.[1]).toMatch(/^'self' 'sha256-[^']+'$/);
    expect(page.headers).toMatchObject({ 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY' });
    const asset = await app.inject({ url: '/assets/app-1.js' });
    expect(asset.headers['cache-control']).toContain('immutable');
    for (const url of ['/../secret.txt', '/..%2fsecret.txt', '/%2e%2e/secret.txt', '/assets/..%2f..%2fsecret.txt', '/assets/%2e%2e%5c%2e%2e%5csecret.txt']) expect((await app.inject({ url })).body, url).not.toContain('secret-du-serveur');
    fs.rmSync(webDir, { recursive: true, force: true });
  });
});
