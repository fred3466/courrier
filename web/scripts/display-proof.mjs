// Parcours de l'écran d'affichage dans la démonstration : préréglages, aperçu à toucher, ordre, couleurs, enregistrement.
// Avec l'adresse d'une démo du serveur, vérifie aussi que tout survit au rechargement de la page.
//   node scripts/display-proof.mjs [http://127.0.0.1:18099]
import { launch, openDemo, overflowing, pause } from './browser.mjs';

const results = [];
const check = (name, ok, detail = '') => {
  results.push(ok);
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` (${detail})` : ''}`);
};
const browser = await launch();
const { page, problems } = await openDemo(browser, { scale: 1, dark: true });
const display = () => page.evaluate(() => window.__courrier.store.getState().settings.display);
const stored = () => page.evaluate(async () => (await window.__courrier.demo.getSettings()).display);
const center = async (sel, text) => {
  const p = await page.evaluate(
    (s, t) => {
      const el = [...document.querySelectorAll(s)].find((e) => !t || e.textContent.trim().startsWith(t) || e.getAttribute('aria-label')?.startsWith(t));
      if (!el) return null;
      const r0 = el.getBoundingClientRect();
      if (!el.closest('.preview, .topbar, .sheet, .toast') && (r0.top < 340 || r0.bottom > innerHeight - 10)) {
        const scroller = el.closest('.settings-scroll');
        if (scroller) scroller.scrollTop += r0.top - 480;
      }
      const r = el.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    },
    sel,
    text,
  );
  if (!p) throw new Error(`introuvable : ${sel} « ${text ?? ''} »`);
  return p;
};
// Appui à des coordonnées réelles : échoue si autre chose recouvre l'élément.
const tap = async (sel, text) => {
  const p = await center(sel, text);
  await page.touchscreen.tap(p.x, p.y);
  await pause(420);
};
const openGroup = () => page.evaluate(() => document.querySelector('.opt-group.is-open')?.id ?? null);
const toDisplay = async () => {
  await page.evaluate(() => { const { nav } = window.__courrier; nav.reset({ name: 'settings' }); nav.go({ name: 'settings-section', section: 'display' }); });
  await page.waitForSelector('.preview .row');
  await pause(500);
};
const toInbox = async () => {
  await page.evaluate(() => window.__courrier.nav.reset({ name: 'inbox' }));
  await page.waitForSelector('.list .row');
  await pause(300);
};

try {
  await toDisplay();
  await tap('.preset-card .preset-name', 'Classique');
  check('un geste applique « Classique »', (await display()).presetId === 'classic' && (await page.$('.preview .row-tab')) !== null);

  // Toucher chaque élément de l'aperçu ouvre ses réglages.
  for (const [part, group] of [['subject', 'opt-subject'], ['who', 'opt-who'], ['preview', 'opt-preview'], ['tab', 'opt-tabs'], ['size', 'opt-tabs'], ['date', 'opt-side'], ['star', 'opt-side'], ['attachment', 'opt-marks'], ['count', 'opt-marks']]) {
    await tap(`.preview [data-part="${part}"]`);
    const seen = await page.evaluate((g) => {
      const head = document.querySelector(`#${g} .opt-head`)?.getBoundingClientRect();
      const preview = document.querySelector('.preview').getBoundingClientRect();
      return head && head.top >= preview.bottom - 2 && head.bottom < innerHeight && preview.top >= 0;
    }, group);
    check(`toucher « ${part} » ouvre ${group}`, (await openGroup()) === group && seen, `${await openGroup()}`);
  }
  // Couleur de conversation et chaleur dans « Classique ».
  await tap('.opt-head', 'Couleur de repère');
  await tap('.choice-chips button', 'Liseré');
  await tap('#opt-colors .switch-row', 'Barre de chaleur');
  check('« Classique » avec liseré et barre de chaleur, sans marqueur de coin', (await page.$$('.preview .row-stripe')).length === 2 && (await page.$$('.preview .row-heat')).length === 2 && (await page.$('.preview .row-corner')) === null);
  await tap('.opt-head', 'Couleur de repère');
  await tap('.preview [data-part="mark"]');
  check('toucher le liseré ouvre ses réglages', (await openGroup()) === 'opt-colors');
  await tap('.preview .segmented button', 'Clair');
  check('aperçu dans l’autre thème sans changer l’application', (await page.$('.preview .theme-light')) !== null && (await page.evaluate(() => document.documentElement.dataset.theme)) === 'dark');
  await tap('.preview .segmented button', 'Sombre');

  // Couleurs, contraste.
  await tap('.preview [data-part="subject"]');
  await page.evaluate(() => {
    const input = document.querySelector('.state-block .tint.is-custom input');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '#303a30');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await pause(300);
  check('contraste insuffisant signalé', (await page.$('.contrast-warning')) !== null, await page.$eval('.contrast-warning span', (e) => e.textContent).catch(() => ''));
  await tap('.contrast-warning button', 'Corriger');
  check('contraste corrigé', (await page.$('.contrast-warning')) === null, (await display()).rowColors.dark.unread.subject);
  await tap('.state-block .tint', 'Couleur #fbbf24');
  check('la couleur suit, pour ce thème seulement', (await page.$eval('.preview .is-unread [data-part="subject"]', (e) => getComputedStyle(e).color)) === 'rgb(251, 191, 36)' && (await display()).rowColors.light.unread.subject === '#0a7a1c');

  // Ordre : doigt, clavier, boutons.
  const orderOf = async () => (await display()).lineOrder.join(' ');
  await tap('.opt-head', 'Ordre des lignes');
  const from = await center('.line-order li:nth-child(1) .line-handle');
  const touch = await page.touchscreen.touchStart(from.x, from.y);
  for (let i = 1; i <= 10; i++) { await touch.move(from.x, from.y + i * 10.6); await pause(20); }
  await touch.end();
  await pause(400);
  check('glisser une ligne au doigt', (await orderOf()) === 'who preview subject', await orderOf());
  await page.focus('.line-order li:nth-child(3) .line-handle');
  await page.keyboard.press('ArrowUp');
  await pause(200);
  await page.keyboard.press('ArrowUp');
  await pause(300);
  check('déplacer au clavier, sans perdre le focus', (await orderOf()) === 'subject who preview' && (await page.evaluate(() => document.activeElement.getAttribute('aria-label'))).includes('Sujet'), await orderOf());
  await tap('.line-order .icon-btn', 'Descendre « Sujet »');
  check('déplacer par les boutons', (await orderOf()) === 'who subject preview');
  const topButton = await page.$eval('.topbar .btn', (e) => e.disabled);
  await tap('.topbar .btn', 'Annuler');
  check('annuler revient d’une étape', !topButton && (await orderOf()) === 'subject who preview');

  // Enregistrer, renommer, mettre à jour, supprimer, rétablir.
  await page.evaluate(() => document.querySelector('.settings-scroll').scrollTo(0, 0));
  const typeName = async (name) => {
    await pause(200);
    await page.$eval('.sheet input', (e) => e.select());
    await page.keyboard.type(name);
    await tap('.sheet-foot .btn', 'Enregistrer');
  };
  const topTap = async (sel, text) => { await page.evaluate(() => document.querySelector('.settings-scroll').scrollTo(0, 0)); await tap(sel, text); };
  await topTap('.preset-actions .btn', 'Enregistrer sous');
  await typeName('Compact');
  check('nom déjà pris refusé', (await page.$('.sheet .form-error')) !== null);
  await typeName('Ambre');
  const saved = await display();
  check('préréglage enregistré', saved.presets.length === 1 && saved.presetId === saved.presets[0].id && saved.presets[0].name === 'Ambre');
  await topTap('.preset-card .preset-name', 'Courrier');
  check('retour à « Courrier »', (await page.$('.preview .row-tab')) === null && (await page.$('.preview .avatar')) !== null);
  await topTap('.preset-card .preset-name', 'Ambre');
  await topTap('.preset-actions .btn', 'Renommer');
  await typeName('Ambre du soir');
  await tap('.opt-head', 'Aperçu du contenu');
  await tap('#opt-preview .segmented button', '1');
  await topTap('.preset-actions .btn', 'Mettre à jour');
  const updated = (await display()).presets[0];
  check('renommé puis mis à jour', updated.name === 'Ambre du soir' && updated.look.previewLines === 1);
  await pause(500);
  check('le client a tout reçu', JSON.stringify((await stored()).presets) === JSON.stringify((await display()).presets));

  // Rechargement : une nouvelle page repart des réglages enregistrés.
  const kept = await stored();
  await toInbox();
  const rowColor = () => page.$eval('.list .is-unread [data-part="subject"]', (e) => getComputedStyle(e).color);
  const inList = await rowColor();
  await page.evaluate(() => window.__courrier.store.start?.());
  await pause(600);
  check('la liste suit, y compris après relecture des réglages', inList === 'rgb(251, 191, 36)' && (await rowColor()) === inList && (await display()).presetId === kept.presetId);

  // L'étoile se touche dans la liste sans ouvrir la conversation.
  const star = () => page.$eval('.list .row-star', (e) => e.getAttribute('aria-pressed'));
  const s0 = await star();
  await tap('.list .row-star');
  await pause(300);
  check('toucher l’étoile suit sans ouvrir', (await star()) !== s0 && (await page.$('.list')) !== null && (await page.$('.conv-scroll')) === null);

  await toDisplay();
  await topTap('.preset-actions .btn', 'Supprimer');
  const gone = (await display()).presets.length === 0;
  await tap('.toast button', 'Annuler');
  check('suppression, puis annulation', gone && (await display()).presets.length === 1 && (await display()).presetId === kept.presetId);

  // Chaque groupe : rien ne dépasse, cibles d'au moins 44 px (120 % ensuite).
  for (const fontScale of [1, 1.3]) {
    await page.evaluate((f) => window.__courrier.store.setDisplay({ fontScale: f }), fontScale);
    const bad = [];
    for (const id of ['order', 'subject', 'who', 'preview', 'tabs', 'side', 'marks', 'colors', 'general', 'list', 'swipe']) {
      if ((await openGroup()) !== `opt-${id}`) await page.evaluate((i) => document.querySelector(`#opt-${i} .opt-head`).click(), id);
      await pause(120);
      bad.push(...(await overflowing(page)).map((o) => `${id} déborde ${o}`));
      bad.push(
        ...(await page.$$eval('.opt-group button, .opt-group select, .opt-group label, .opt-group input[type=range], .preset-actions .btn', (els) =>
          els.map((e) => [e.textContent.trim().slice(0, 20) || e.getAttribute('aria-label'), e.getBoundingClientRect()]).filter(([, r]) => r.height < 43.9 || r.width < 40).map(([t, r]) => `${t} ${Math.round(r.width)}×${Math.round(r.height)}`),
        )),
      );
    }
    check(`tous les groupes à ${fontScale * 100} %`, bad.length === 0, [...new Set(bad)].slice(0, 6).join(' ; '));
  }
  check('aucune erreur de console', problems.length === 0, problems.join(' | '));
} catch (error) {
  await page.screenshot({ path: '/tmp/display-failure.png' });
  check('parcours interrompu', false, `${error.message} ${problems.join(' | ')}`);
}

const base = process.argv[2];
if (base) {
  const context = await browser.createBrowserContext();
  const { page: real } = await openDemo({ newPage: () => context.newPage() }, { url: base, scale: 2, dark: true });
  const press = async (sel, text) => {
    const el = (await real.evaluateHandle((s, t) => [...document.querySelectorAll(s)].find((e) => e.textContent.trim().startsWith(t)), sel, text)).asElement();
    if (!el) throw new Error(`introuvable : ${sel} « ${text} »`);
    await el.scrollIntoView();
    await el.tap();
    await pause(500);
  };
  const subject = () => real.$eval('.list .row', (e) => ({ part: e.querySelector('.row-primary').dataset.part, tab: e.querySelector('.row-tab')?.textContent, size: e.querySelector('.row-tab.is-size')?.textContent }));
  try {
    await real.waitForSelector('.access input[type="password"]', { visible: true });
    await real.type('.access input[type="password"]', process.env.COURRIER_PASSWORD ?? 'courrier-demo');
    await press('.access .btn', 'Se connecter');
    await real.waitForSelector('.list .row');
    await press('.bottom-nav button', 'Réglages');
    await press('.settings-menu button', 'Affichage');
    await press('.preset-name', 'Classique');
    await press('.opt-head', 'Aperçu du contenu');
    await press('#opt-preview .segmented button', '2');
    await press('.preset-actions .btn', 'Enregistrer sous');
    await press('.sheet-foot .btn', 'Enregistrer');
    await pause(900);
    await real.reload();
    await real.waitForSelector('.list .row');
    await pause(600);
    const row = await subject();
    check('serveur : la liste garde la présentation après rechargement', row.part === 'subject' && row.tab.includes('@') && /\d (o|Ko|Mo)$/.test(row.size), JSON.stringify(row));
    await real.screenshot({ path: '/tmp/display-server.png' });
    await press('.bottom-nav button', 'Réglages');
    await press('.settings-menu button', 'Affichage');
    const cards = await real.$$eval('.preset-card', (els) => els.map((e) => `${e.textContent.trim().slice(-16)}${e.classList.contains('is-on') ? ' *' : ''}`));
    check('serveur : le préréglage enregistré est là, et actif', cards.length === 4 && cards[3].endsWith('Ma présentation *'), cards[3]);
  } catch (error) {
    check('serveur', false, error.message);
  }
}
await browser.close();
console.log(`${results.filter(Boolean).length} / ${results.length}`);
process.exitCode = results.every(Boolean) ? 0 : 1;
