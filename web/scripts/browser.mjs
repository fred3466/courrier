// Outils communs aux scripts qui pilotent la démonstration dans Chrome.
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import puppeteer from 'puppeteer-core';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const DEMO_FILE = resolve(ROOT, 'dist-demo/index.html');

export async function launch() {
  if (!existsSync(DEMO_FILE)) throw new Error("Lancez d'abord « npm run build:demo ».");
  return puppeteer.launch({
    executablePath: process.env.CHROME_PATH ?? (process.platform === 'win32' ? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe' : '/usr/bin/google-chrome'),
    headless: true,
    // Sans locale UTF-8, Chrome ne sait pas lire un fichier au nom accentué.
    env: { ...process.env, LC_ALL: process.env.LC_ALL ?? 'C.UTF-8' },
    args: ['--no-sandbox', '--hide-scrollbars', '--force-color-profile=srgb'],
  });
}

/** Ouvre la démonstration ; `problems` reçoit erreurs de console et requêtes réseau inattendues. */
export async function openDemo(browser, { width = 360, height = 780, dark = false, touch = true, scale = 2, url } = {}) {
  const page = await browser.newPage();
  const problems = [];
  page.on('console', (m) => ['error', 'warn'].includes(m.type()) && problems.push(`console ${m.type()} : ${m.text()}`));
  page.on('pageerror', (e) => problems.push(`exception : ${e.message}`));
  page.on('request', (r) => /^(https?|wss?):/.test(r.url()) && problems.push(`réseau : ${r.url()}`));
  await page.setViewport({ width, height, deviceScaleFactor: scale, hasTouch: touch, isMobile: touch });
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }]);
  await page.goto(url ?? pathToFileURL(DEMO_FILE).href);
  if (!url) await page.waitForSelector('.row');
  return { page, problems };
}

export const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/** Largeur qui dépasse : éléments visibles sortant du cadre, hors zones à défilement horizontal voulu. */
export function overflowing(page) {
  return page.evaluate(() => {
    const w = document.documentElement.clientWidth;
    const out = [];
    if (document.documentElement.scrollWidth > w) out.push(`document ${document.documentElement.scrollWidth}`);
    for (const el of document.querySelectorAll('.app *, .sheet *')) {
      if (el.closest('.account-chips, .conv-pills, .sr-only, svg, .row-swipe')) continue;
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.right > w + 1) out.push(`${el.className || el.tagName} ${Math.round(r.right)}`);
    }
    return out.slice(0, 8);
  });
}
