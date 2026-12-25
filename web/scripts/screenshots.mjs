// Captures d'écran de la démonstration, écrites dans web/screenshots/.
//   npm run screenshots            toutes
//   npm run screenshots -- inbox   celles dont le nom suit ce motif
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

const section = (name) => (page) => page.evaluate((n) => { const { nav } = window.__courrier; nav.reset({ name: 'settings' }); nav.go({ name: 'settings-section', section: n }); }, name);
const type = (sel, text) => (page) => page.type(sel, text);
const tap = (text, sel = 'button') => async (page) => {
  const handle = await page.evaluateHandle((s, t) => [...document.querySelectorAll(s)].find((e) => e.textContent.trim().startsWith(t) || e.getAttribute('aria-label') === t), sel, text);
  await handle.asElement().scrollIntoView();
  await handle.asElement().click();
  await pause(350);
};
const firstRun = async (page) => {
  await page.evaluate(() => {
    const { demo, store } = window.__courrier;
    demo.simulateFirstRun();
    void store.logout();
  });
  await page.waitForSelector('.access');
};
const wizard = (email) => async (page) => {
  await page.evaluate(() => window.__courrier.nav.go({ name: 'account-add' }));
  await page.waitForSelector('.wizard input');
  await page.type('.wizard input', email);
  await tap('Continuer')(page);
};
const editRule = (options) => (page) => page.evaluate((o) => window.__courrier.nav.editRule(o), options);

const SHOTS = [
  ['01-reception', {}, []],
  ['02-conversation', {}, [openRow(0)]],
  ['03-libelles', {}, [tab('labels')]],
  ['04-ecriture', {}, [reply]],
  ['05-brouillons', {}, [tab('drafts')]],
  ['06-reglages-affichage', {}, [tab('settings'), go({ name: 'settings-section', section: 'display' })]],
  ['07-reglages-affichage-bas', {}, [tab('settings'), go({ name: 'settings-section', section: 'display' }), wait(400), click('#opt-subject .opt-head')]],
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
  ['40-premier-lancement', {}, [firstRun]],
  ['41-session-expiree', {}, [reply, (page) => page.evaluate(() => window.__courrier.store.sessionExpired())]],
  ['42-accueil-sans-compte', {}, [firstRun, type('.access label:nth-of-type(1) input', 'motdepasse-essai'), type('.access label:nth-of-type(2) input', 'motdepasse-essai'), tap('Définir')]],
  ['43-compte-gmail', {}, [wizard('camille.martin@gmail.com')]],
  ['44-compte-erreur', {}, [wizard('camille@atelier-exemple.fr'), type('.wizard .input-with-button input', 'faux'), tap('Vérifier'), wait(300), scroll('.wizard-scroll', 400)]],
  ['45-compte-avance', {}, [wizard('camille@atelier-exemple.fr'), tap('Réglages avancés', 'summary'), tap('Accepter un certificat', '.switch-row'), scroll('.wizard-scroll', 5000)]],
  ['46-compte-identite', {}, [wizard('camille.martin@gmail.com'), type('.wizard .input-with-button input', 'essai'), tap('Vérifier')]],
  ['47-compte-synchro', {}, [wizard('camille.martin@gmail.com'), type('.wizard .input-with-button input', 'essai'), tap('Vérifier'), tap('Ajouter ce compte')]],
  ['50-comptes', {}, [section('accounts')]],
  ['51-compte', {}, [section('accounts'), wait(200), click('.item')]],
  ['52-compte-dossiers', {}, [section('accounts'), wait(200), click('.item'), wait(400), scroll('.settings-scroll', 520)]],
  ['60-regles', {}, [section('rules')]],
  ['61-regle', {}, [section('rules'), wait(300), click('.rule-main')]],
  ['62-regle-alors', {}, [section('rules'), wait(300), click('.rule-main'), wait(600), scroll('.settings-scroll', 560)]],
  ['63-regle-apercu', {}, [section('rules'), wait(300), click('.rule-main'), wait(600), scroll('.settings-scroll', 1150)]],
  ['64-regle-vide', {}, [editRule({})]],
  ['70-notifications', {}, [section('notifications')]],
  ['71-notifications-detail', {}, [section('notifications'), wait(300), tap('Haute', '.policy-head'), scroll('.settings-scroll', 560)]],
  ['72-libelle-notifications', {}, [tab('labels'), wait(400), click('.label-row .icon-btn'), wait(400), tap('Sur mesure'), scroll('.sheet-body', 700)]],
  ['80-interop', {}, [section('interop')]],
  ['81-jeton', {}, [section('interop'), wait(300), tap('Créer un jeton'), type('.sheet input', 'Gestion de projets'), tap('Créer le jeton')]],
  ['82-webhook', {}, [section('interop'), wait(300), tap('Ajouter un webhook')]],
  ['83-liens', {}, [openRow(0), wait(500), tap('Autres actions', '.conv-head .icon-btn'), tap('Liens vers')]],
  ['90-regle-sombre', { dark: true }, [section('rules'), wait(300), click('.rule-main')]],
  ['91-notifications-sombre', { dark: true }, [section('notifications')]],
  ['92-regles-deux-volets', { width: 1280, height: 800, touch: false, scale: 1 }, [section('rules'), wait(300), click('.rule-main')]],
  ['31-reception-412', { width: 412, height: 915 }, []],
  ['32-deux-volets', { width: 1280, height: 800, touch: false, scale: 1 }, [openRow(1)]],
];

const preset = (id) => async (page) => {
  await section('display')(page);
  await pause(300);
  await tap({ classic: 'Classique', compact: 'Compact' }[id], '.preset-name')(page);
  await tab('inbox')(page);
  await pause(300);
};
const custom = { lineOrder: ['subject', 'preview', 'who'], previewLines: 2, senderFormat: 'nameAddress', accountTab: 'name', sizePlace: 'column', datePlace: 'column', dateFormat: 'absoluteTime', starPlace: 'column', colorTarget: 'stripe', showAvatars: false, chipsPlace: 'below', textScale: { subject: 1.1, who: 0.85, preview: 0.95 }, rowColors: { light: { unread: { subject: '#1d4ed8', bold: true, background: '#fef9c3' } }, dark: { unread: { subject: '#fbbf24', bold: true, background: '#14213d' } } } };
for (const [suffix, dark] of [['clair', false], ['sombre', true]]) {
  SHOTS.push(
    [`100-courrier-${suffix}`, { dark }, []],
    [`101-classique-${suffix}`, { dark }, [preset('classic')]],
    [`102-compact-${suffix}`, { dark }, [preset('compact')]],
    [`103-personnalise-${suffix}`, { dark }, [display(custom)]],
    [`104-reglages-${suffix}`, { dark }, [preset('classic'), section('display')]],
    [`105-reglages-sujet-${suffix}`, { dark }, [preset('classic'), section('display'), wait(400), click('#opt-subject .opt-head')]],
    [`106-classique-a-plat-${suffix}`, { dark }, [preset('classic'), display({ inboxMode: 'messages' })]],
  );
}
SHOTS.push(
  ['107-classique-envoyes', { dark: true }, [preset('classic'), go({ name: 'list', view: 'sent' })]],
  ['108-classique-libelle', { dark: true }, [preset('classic'), tab('labels'), openLabel]],
  ['113-classique-lisere-chaleur', { dark: true }, [preset('classic'), display({ colorTarget: 'stripe', showHeatBar: true })]],
  ['109-classique-deux-volets', { dark: true, width: 1280, height: 800, touch: false, scale: 1 }, [preset('classic'), openRow(1)]],
  ['110-reglages-deux-volets', { width: 1280, height: 800, touch: false, scale: 1 }, [section('display')]],
  ['111-reglages-ordre', {}, [section('display'), wait(400), click('#opt-order .opt-head')]],
  ['112-reglages-couleurs', { dark: true }, [preset('classic'), section('display'), wait(400), click('#opt-colors .opt-head')]],
);

const filter = process.argv[2];
const browser = await launch();
let failures = 0;
for (const [name, options, steps] of SHOTS) {
  if (filter && !new RegExp(filter).test(name)) continue;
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
