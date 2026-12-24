// Captures d'écran de la démonstration, écrites dans web/screenshots/.
//   npm run screenshots            toutes
//   npm run screenshots -- inbox   celles dont le nom contient « inbox »
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { ROOT, launch, openDemo, overflowing, pause } from './browser.mjs';

const OUT = resolve(ROOT, 'screenshots');
mkdirSync(OUT, { recursive: true });

const go = (route) => (page) => page.evaluate((r) => window.__courrier.nav.go(r), route);
const tab = (name) => (page) => page.evaluate((n) => window.__courrier.nav.reset({ name: n }), name);
const display = (patch) => (page) => page.evaluate((p) => window.__courrier.store.setDisplay(p), patch);
const scroll = (sel, y) => (page) => page.evaluate((s, v) => document.querySelector(s)?.scrollTo(0, v), sel, y);
const openRow = (index) => async (page) => (await page.$$('.row'))[index]?.click();
const click = (sel) => (page) => page.click(sel);
const wait = (ms) => () => pause(ms);
const reply = async (page) => {
  await openRow(1)(page);
  await page.waitForSelector('.conv-reply .is-primary');
  await page.click('.conv-reply .is-primary');
  await page.waitForSelector('.compose-body');
  await page.type('.compose-body', 'Bonjour,\n\nC’est noté, je m’en occupe demain matin.');
};

/** Première conversation dont le dernier message est en HTML. */
const openHtml = (page) =>
  page.evaluate(async () => {
    const { demo, nav } = window.__courrier;
    for (const c of (await demo.listConversations({ view: 'inbox', sort: 'heat', limit: 60 })).items) {
      const last = (await demo.getConversation(c.id)).messages.at(-1);
      if ((await demo.getMessage(last.id)).bodyHtml) return nav.go({ name: 'conversation', id: c.id });
    }
  });
const openLabel = (page) => page.evaluate(async () => window.__courrier.nav.go({ name: 'label', id: (await window.__courrier.demo.listLabels())[0].id }));

const SHOTS = [
  ['01-reception', {}, []],
  ['02-conversation', {}, [openRow(0)]],
  ['03-libelles', {}, [tab('labels')]],
  ['04-ecriture', {}, [reply]],
  ['05-brouillons', {}, [tab('drafts')]],
  ['06-reglages-affichage', {}, [tab('settings'), go({ name: 'settings-section', section: 'display' })]],
  ['07-reglages-affichage-bas', {}, [tab('settings'), go({ name: 'settings-section', section: 'display' }), wait(400), scroll('.settings-scroll', 760)]],
  ['08-reglages-chaleur', {}, [tab('settings'), go({ name: 'settings-section', section: 'heat' })]],
  ['09-reglages', {}, [tab('settings')]],
  ['10-tiroir', {}, [click('.menu-btn')]],
  ['11-envoyes', {}, [go({ name: 'list', view: 'sent' })]],
  ['12-compacte-fond', {}, [display({ density: 'compact', colorTarget: 'background', previewLines: 0 })]],
  ['12b-compacte-sans-reperes', {}, [display({ density: 'compact', previewLines: 0, showAvatars: false, showHeatBar: false, showAccountStripe: false, showLabelChips: false, showPriorityBadge: false, fontScale: 1.15 })]],
  ['13-aeree-point', {}, [display({ density: 'comfortable', colorTarget: 'dot', previewLines: 2, senderFirst: false, groupByDate: true })]],
  ['14-editeur-libelle', {}, [tab('labels'), wait(400), click('.label-row .icon-btn')]],
  ['15-chaleur-expliquee', {}, [openRow(1), wait(500), click('.conv-pills .pill:nth-child(2)')]],
  ['16-libelle', {}, [tab('labels'), openLabel]],
  ['21-reception-sombre', { dark: true }, []],
  ['22-conversation-sombre', { dark: true }, [openRow(0)]],
  ['23-libelles-sombre', { dark: true }, [tab('labels')]],
  ['24-affichage-sombre', { dark: true }, [tab('settings'), go({ name: 'settings-section', section: 'display' })]],
  ['25-courrier-html-sombre', { dark: true }, [openHtml]],
  ['31-reception-412', { width: 412, height: 915 }, []],
  ['32-deux-volets', { width: 1280, height: 800, touch: false, scale: 1 }, [openRow(1)]],
];

const filter = process.argv[2];
const browser = await launch();
let failures = 0;
for (const [name, options, steps] of SHOTS) {
  if (filter && !name.includes(filter)) continue;
  const { page, problems } = await openDemo(browser, options);
  await page.evaluate(() => document.fonts.ready);
  for (const step of steps) await step(page);
  await pause(700);
  const overflow = await overflowing(page);
  await page.screenshot({ path: resolve(OUT, `${name}.png`) });
  if (overflow.length || problems.length) {
    failures++;
    console.log(`✗ ${name}`, ...overflow.map((o) => `débordement : ${o}`), ...problems);
  } else console.log(`✓ ${name}`);
  await page.close();
}
await browser.close();
process.exitCode = failures ? 1 : 0;
