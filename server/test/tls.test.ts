/** Serveur personnel à certificat auto-signé. */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Account, Page, MessageSummary } from '@courrier/shared';
import { PERSO, personalCorpus } from '../src/demo/corpus';
import { accountInput, mailHost, stopHosts, TestServer, type MailHost } from './helpers';

let host: MailHost;
let s: TestServer;
const proxies: tls.Server[] = [];
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'courrier-tls-'));

async function wrap(target: number): Promise<number> {
  const server = tls.createServer({ key: fs.readFileSync(path.join(dir, 'k.pem')), cert: fs.readFileSync(path.join(dir, 'c.pem')) }, (client) => {
    const up = net.connect(target, '127.0.0.1');
    for (const x of [client, up]) x.on('error', () => {});
    client.pipe(up).pipe(client);
  });
  server.on('tlsClientError', () => {});
  proxies.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return (server.address() as net.AddressInfo).port;
}

beforeAll(async () => {
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=pve.exemple.fr', '-keyout', path.join(dir, 'k.pem'), '-out', path.join(dir, 'c.pem')], { stdio: 'ignore' });
  host = await mailHost(PERSO, personalCorpus());
  s = await TestServer.start();
});
afterAll(async () => {
  await s.stop();
  for (const p of proxies) p.close();
  await stopHosts(host);
  fs.rmSync(dir, { recursive: true, force: true });
});

it('refuse un certificat auto-signé, sauf accord explicite', async () => {
  const [imap, smtp] = [await wrap(host.imap.port), await wrap(host.smtp.port)];
  const endpoints = (allow: boolean) => ({
    imap: { host: '127.0.0.1', port: imap, security: 'tls', allowInvalidCert: allow },
    smtp: { host: '127.0.0.1', port: smtp, security: 'tls', allowInvalidCert: allow },
  });
  const strict = await s.ok('POST', '/accounts/test', accountInput(host, endpoints(false)));
  expect([strict.imap.code, strict.smtp.code]).toEqual(['tls', 'tls']);
  expect(strict.imap.error).toContain('auto-signé');
  const account = await s.ok<Account>('POST', '/accounts', accountInput(host, endpoints(true)));
  expect(account.imap.allowInvalidCert).toBe(true);
  await s.app.ctx.sync.settle();
  expect((await s.ok<Page<MessageSummary>>('GET', '/messages?view=inbox')).items).toHaveLength(8);
});
