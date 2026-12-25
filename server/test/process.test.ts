/** Le vrai processus : arrêt brutal pendant la synchro, dossiers à espaces, journal dans un fichier. */
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { MessageSummary, Page } from '@courrier/shared';
import { loadConfig } from '../src/config';
import { mime, PERSO } from '../src/demo/corpus';
import { accountInput, mailHost, stopHosts, until, type MailHost } from './helpers';

const TOTAL = 1200;
let child: ChildProcess | undefined;
let host: MailHost | undefined;
let root = '';
afterEach(async () => {
  child?.kill('SIGKILL');
  if (host) await stopHosts(host);
  if (root) fs.rmSync(root, { recursive: true, force: true });
});

describe('configuration', () => {
  it('sans réglage : cette seule machine ; démonstration par --demo, sans variable d’environnement', () => {
    expect(loadConfig({}, '/x', [])).toMatchObject({ host: '127.0.0.1', port: 8080, demo: false });
    expect(loadConfig({}, '/x', ['--demo']).demo).toBe(true);
    expect(loadConfig({ COURRIER_LOG_FILE: 'j.log' }, '/x', []).logFile).toBe(path.resolve('/x', 'j.log'));
  });
});

describe('paquet construit', () => {
  it('n’exige aucune dépendance facultative au démarrage', () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'courrier paquet '));
    execFileSync(process.execPath, [path.resolve('build.mjs'), root], { stdio: 'pipe' });
    const optional = Object.keys((JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf8')) as { optionalDependencies: Record<string, string> }).optionalDependencies);
    // Fichiers chargés d'emblée : index.js et ce qu'il importe statiquement.
    const seen = new Set<string>();
    const load = (file: string): void => {
      if (seen.has(file)) return;
      seen.add(file);
      for (const m of fs.readFileSync(path.join(root, file), 'utf8').matchAll(/^(?:import|export)\b[^'"\n]*?(?:from )?["']([^"']+)["'];?$/gm)) {
        const name = m[1] ?? '';
        expect(optional.some((o) => name === o || name.startsWith(`${o}/`)), `${file} importe ${name}`).toBe(false);
        if (name.startsWith('./')) load(name.slice(2));
      }
    };
    load('index.js');
    expect(fs.readdirSync(root).filter((f) => f.endsWith('.js')).length).toBeGreaterThan(seen.size);
  });
});

describe('processus', () => {
  it('tué net pendant la première synchro, puis relancé : tout est là, une seule fois, et le serveur est intact', async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'courrier essai '));
    const logFile = path.join(root, 'journal de bord.log');
    host = await mailHost(PERSO, { inbox: Array.from({ length: TOTAL }, (_, i) => mime({ id: `m${i}@x.fr`, from: `Z${i % 40} <z${i % 40}@x.fr>`, to: PERSO.email, subject: `Sujet ${i}`, ago: i / 2, text: `Texte ${i}` })) });
    const before = JSON.stringify(host.imap.mailbox('inbox').messages.map((m) => [m.uid, m.flags.filter((f) => f !== '\\Recent')]));

    const start = async (): Promise<string> => {
      fs.rmSync(logFile, { force: true });
      child = spawn(process.execPath, ['--import', 'tsx', path.resolve('src/index.ts')], {
        env: { ...process.env, COURRIER_PORT: '0', COURRIER_DATA_DIR: path.join(root, 'mes données'), COURRIER_LOG_FILE: logFile, COURRIER_PASSWORD: 'motdepasse' },
        stdio: 'inherit',
      });
      return until('écoute', () => /listening at (http:\/\/127\.0\.0\.1:\d+)/.exec(fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8') : '')?.[1], 20_000);
    };
    let base = await start();
    const login = await fetch(`${base}/api/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'motdepasse' }) });
    const cookie = login.headers.get('set-cookie')?.split(';')[0] ?? '';
    const headers = { cookie, 'X-Requested-With': 'courrier', 'Content-Type': 'application/json' };
    const total = async (): Promise<number> => ((await (await fetch(`${base}/api/v1/messages?view=inbox&limit=1`, { headers })).json()) as Page<MessageSummary>).total ?? 0;
    await fetch(`${base}/api/v1/accounts`, { method: 'POST', headers, body: JSON.stringify(accountInput(host)) });
    const partial = await until('synchro entamée', total, 20_000);
    child?.kill('SIGKILL');
    await new Promise((r) => child?.once('exit', r));
    expect(partial).toBeLessThan(TOTAL);

    base = await start();
    await until('synchro reprise', async () => (await total()) >= TOTAL, 40_000);
    expect(await total()).toBe(TOTAL);
    expect(JSON.stringify(host.imap.mailbox('inbox').messages.map((m) => [m.uid, m.flags.filter((f) => f !== '\\Recent')]))).toBe(before);
    // Arrêt demandé : propre et rapide.
    const stopped = new Promise((r) => child?.once('exit', r));
    child?.kill('SIGTERM');
    expect(await stopped).toBe(0);
    expect(fs.readFileSync(logFile, 'utf8')).not.toContain('motdepasse');
  }, 90_000);
});
