// Parcours réels dans la démonstration : appuis, balayage, saisie. Échoue à la première incohérence ou erreur de console.
//   node scripts/journeys.mjs
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { DEMO_FILE, launch, openDemo, overflowing, pause } from './browser.mjs';

const results = [];
const check = (name, ok, detail = '') => {
  results.push(ok);
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` (${detail})` : ''}`);
};

const browser = await launch();
const { page, problems } = await openDemo(browser, { scale: 1 });

const texts = (sel) => page.$$eval(sel, (els) => els.map((e) => e.textContent.trim()));
const ids = () => page.$$eval('.list .row', (els) => els.map((e) => e.dataset.rowId));
const demoConv = (id) => page.evaluate((i) => window.__courrier.demo.getConversation(i), id);
const tapText = async (sel, text) => {
  const ok = await page.evaluate(
    (s, t) => {
      const el = [...document.querySelectorAll(s)].find((e) => e.textContent.trim().startsWith(t) || e.textContent.trim().endsWith(t) || e.getAttribute('aria-label') === t);
      if (!el) return false;
      el.scrollIntoView({ block: 'center' });
      el.setAttribute('data-tap', '1');
      return true;
    },
    sel,
    text,
  );
  if (!ok) throw new Error(`introuvable : ${sel} « ${text} »`);
  await (await page.$('[data-tap]')).tap();
  await page.evaluate(() => document.querySelector('[data-tap]')?.removeAttribute('data-tap'));
  await pause(450);
};
const swipe = async (index, dx) => {
  const box = await (await page.$$('.list .row'))[index].boundingBox();
  const y = box.y + box.height / 2;
  const x = dx < 0 ? 300 : 60;
  const touch = await page.touchscreen.touchStart(x, y);
  for (let i = 1; i <= 8; i++) {
    await touch.move(x + (dx * i) / 8, y);
    await pause(16);
  }
  const armed = (await page.$('.row-swipe.is-armed')) !== null;
  await touch.end();
  await pause(500);
  return armed;
};

try {
  // 1. Lire une conversation.
  const convId = (await ids())[1];
  const before = await demoConv(convId);
  await (await page.$$('.list .row'))[1].tap();
  await page.waitForSelector('.msg.is-open .msg-body');
  await pause(500);
  check('ouvrir une conversation', (await texts('.conv-intro h1'))[0].replace(/\u00a0/g, ' ') === before.title, before.title);
  const bodyShown = await page.evaluate(() => {
    const f = document.querySelector('.mail-frame');
    return (f ? f.contentDocument.body.innerText : (document.querySelector('.mail-text')?.innerText ?? '')).length;
  });
  check('le corps du message est affiché', bodyShown > 20, `${bodyShown} caractères`);

  // 2. Priorité et couleur.
  await tapText('.conv-pills .pill', `Priorité Haute`);
  await tapText('.sheet .menu-item', 'Urgente');
  check('changer la priorité', (await demoConv(convId)).priority === 4 && (await texts('.conv-pills .pill'))[0].startsWith('Urgente'));
  await tapText('.conv-pills .pill', 'Couleur');
  await tapText('.sheet .segmented button', 'Choisie');
  await tapText('.sheet .swatch', 'Couleur #9333ea');
  await tapText('.sheet .icon-btn', 'Fermer');
  const headColor = await page.$eval('.conv-head', (e) => getComputedStyle(e).backgroundColor);
  check('choisir une couleur', headColor === 'rgb(147, 51, 234)' && (await demoConv(convId)).colorMode === 'manual', headColor);

  // 3. Libellé.
  await tapText('.conv-labels .pill', 'Modifier');
  await tapText('.sheet .menu-item', 'Factures');
  await tapText('.sheet .icon-btn', 'Fermer');
  check('poser un libellé', (await texts('.conv-labels .chip')).includes('Factures'));

  // 4. Répondre, envoyer, retrouver l'envoi dans la conversation.
  await tapText('.conv-reply .btn', 'Répondre');
  await page.waitForSelector('.compose-body');
  await page.focus('.compose-body');
  await page.keyboard.down('Control');
  await page.keyboard.press('Home');
  await page.keyboard.up('Control');
  await page.keyboard.type('Parcours automatique : je prends le saumon.');
  await tapText('.send-btn', 'Envoyer');
  await page.waitForSelector('.conv-scroll');
  await pause(900);
  const lastMsg = (await texts('.msg')).at(-1);
  check("l'envoi apparaît dans la conversation", lastMsg.startsWith('Moi') && lastMsg.includes('je prends le saumon'), lastMsg.slice(0, 60));
  check('le compteur de messages suit', (await demoConv(convId)).messageCount === before.messageCount + 1);

  // 5. Scinder.
  await tapText('.conv-head .icon-btn', 'Autres actions');
  await tapText('.sheet .menu-item', 'Sortir des messages');
  await (await page.$$('.msg-head'))[0].tap();
  await (await page.$$('.msg-head'))[1].tap();
  await tapText('.conv-reply .btn', 'Sortir 2 messages');
  await pause(500);
  const afterSplit = await demoConv(convId);
  check('scinder une conversation', afterSplit.messageCount === before.messageCount - 1, `${afterSplit.messageCount} messages restants`);
  await tapText('.toast button', 'Ouvrir');
  check('ouvrir la conversation créée', (await texts('.msg')).length === 2);
  while (!(await page.$('.bottom-nav'))) await tapText('.conv-head .icon-btn', 'Retour');

  // 6. Tri.
  await pause(300);
  const heatOrder = await ids();
  await tapText('.filterbar .segmented button', 'Date');
  const dateOrder = await ids();
  await tapText('.filterbar .segmented button', 'Priorité');
  const prios = await page.evaluate(async (list) => Promise.all(list.map(async (i) => { const c = await window.__courrier.demo.getConversation(i); return [c.pinned, c.effectivePriority]; })), await ids());
  const free = prios.filter(([pinned]) => !pinned).map(([, p]) => p);
  check('changer le tri', heatOrder.join() !== dateOrder.join() && free.every((p, i) => i === 0 || p <= free[i - 1]), `priorités ${[...new Set(free)].join(' ')}`);
  await tapText('.filterbar .segmented button', 'Chaleur');

  // 7. Balayages : archiver, annuler, lu / non lu.
  const target = (await ids())[2];
  const armed = await swipe(2, -150);
  check('balayer vers la gauche archive', armed && !(await ids()).includes(target) && !(await demoConv(target)).inInbox);
  await tapText('.toast button', 'Annuler');
  await pause(400);
  check('annuler remet la conversation en réception', (await ids()).includes(target));
  const second = (await ids())[2];
  const unreadBefore = (await demoConv(second)).unreadCount;
  await swipe(2, 150);
  const unreadAfter = (await demoConv(second)).unreadCount;
  check('balayer vers la droite change lu / non lu', unreadBefore > 0 !== unreadAfter > 0, `${unreadBefore} → ${unreadAfter}`);
  const stay = await ids();
  await swipe(1, -40);
  check('un balayage court ne fait rien', (await ids()).join() === stay.join());

  // 8. Fusionner deux conversations par la sélection.
  const [, a, , b] = await ids();
  const [ca, cb] = [await demoConv(a), await demoConv(b)];
  const avatars = await page.$$('.list .row .avatar');
  await avatars[1].tap();
  await pause(200);
  await (await page.$$('.list .row'))[3].tap();
  await tapText('.topbar .icon-btn', 'Fusionner');
  await tapText('.dialog .btn', 'Fusionner');
  await pause(500);
  const mergedId = (await ids()).find((i) => i === a || i === b);
  const merged = await demoConv(mergedId);
  check('fusionner deux conversations', merged.messageCount === ca.messageCount + cb.messageCount && (await ids()).filter((i) => i === a || i === b).length === 1, `${ca.messageCount} + ${cb.messageCount} = ${merged.messageCount}`);

  // 9. Réglages d'affichage : la liste change.
  const height = () => page.$eval('.list .row', (e) => e.getBoundingClientRect().height);
  const h0 = await height();
  await tapText('.bottom-nav button', 'Réglages');
  await tapText('.settings-menu button', 'Affichage');
  await pause(400);
  await tapText('.opt-title', 'Thème, densité');
  await tapText('.segmented button', 'Compacte');
  await tapText('.opt-title', 'Aperçu du contenu');
  await tapText('.segmented button', 'Aucune');
  await tapText('.opt-title', 'Couleur de repère');
  await tapText('.choice-chips button', 'Fond');
  await tapText('.switch-row', 'Barre de chaleur');
  await tapText('.opt-title', 'Interlocuteurs');
  await tapText('.switch-row', 'Avatars');
  await tapText('.opt-title', 'Tri et regroupement');
  await tapText('.switch-row', 'Intertitres');
  await tapText('.topbar .icon-btn', 'Retour');
  await tapText('.bottom-nav button', 'Réception');
  await page.waitForSelector('.list .row');
  const h1 = await height();
  const now = await page.evaluate(() => ({
    avatar: document.querySelectorAll('.list .avatar').length,
    heat: document.querySelectorAll('.row-heat').length,
    preview: document.querySelectorAll('.row-preview').length,
    background: document.querySelectorAll('.row.color-background').length,
    groups: document.querySelectorAll('.group-title').length,
  }));
  check('les réglages changent la liste', h1 < h0 && now.avatar + now.heat + now.preview === 0 && now.background > 5 && now.groups > 1, `ligne ${Math.round(h0)} → ${Math.round(h1)} px, ${now.groups} intertitres`);

  // 10. Brouillons, envoyés, recherche.
  await tapText('.topbar .icon-btn', 'Rechercher');
  await page.keyboard.type('facture');
  await pause(700);
  check('rechercher', (await ids()).length > 0, `${(await ids()).length} résultats`);
  await tapText('.topbar .icon-btn', 'Fermer la recherche');
  await tapText('.topbar .icon-btn', 'Menu');
  await tapText('.drawer button', 'Envoyés');
  check('les envois de tous les comptes sont réunis', (await texts('.list .row')).some((t) => t.includes('Repas de Noël')));
  await tapText('.bottom-nav button', 'Brouillons');
  const n = (await texts('.draft-row')).length;
  await tapText('.topbar .icon-btn', 'Écrire');
  await page.type('.address-field input', 'julien');
  await pause(500);
  await tapText('.suggestions button', 'Julien');
  await page.type('.compose-subject', 'Brouillon de parcours');
  await tapText('.topbar .icon-btn', 'Fermer et garder le brouillon');
  await pause(500);
  const drafts = await texts('.draft-row');
  check('un message fermé reste en brouillon', drafts.length === n + 1 && drafts.some((t) => t.includes('Brouillon de parcours')));

  // 11. Texte agrandi au maximum : rien ne dépasse.
  await page.evaluate(() => window.__courrier.store.setDisplay({ fontScale: 1.3, density: 'normal', showAvatars: true, previewLines: 3 }));
  for (const route of [{ name: 'inbox' }, { name: 'labels' }, { name: 'drafts' }, { name: 'settings' }, { name: 'settings-section', section: 'display' }, { name: 'settings-section', section: 'heat' }, { name: 'conversation', id: convId }, { name: 'compose', key: 99, mode: 'new' }, { name: 'account-add' }, { name: 'rule-editor', key: 98 }, ...['accounts', 'rules', 'notifications', 'interop'].map((section) => ({ name: 'settings-section', section }))]) {
    await page.evaluate((r) => window.__courrier.nav.go(r), route);
    await pause(400);
    const over = await overflowing(page);
    if (over.length) check(`texte à 130 % : ${route.section ?? route.name}`, false, over.join(', '));
  }
  await page.evaluate(() => window.__courrier.store.setDisplay({ fontScale: 1 }));

  // 12. Règle créée pas à pas, puis retrouvée depuis la fiche du libellé.
  await page.evaluate(() => window.__courrier.nav.reset({ name: 'settings' }));
  await pause(300);
  await tapText('.settings-menu button', 'Règles');
  await tapText('.topbar .icon-btn', 'Nouvelle règle');
  await page.type('.address-field input', 'nadia');
  await pause(500);
  await tapText('.suggestions button', 'Nadia');
  await tapText('.address-text', '');
  await pause(700);
  check('une adresse s’élargit à son domaine', (await texts('.rule-live'))[0].includes('vient de tout '), (await texts('.rule-count'))[0]);
  await tapText('.rule-add .pill', 'Sujet');
  await tapText('.toggles button', 'Factures');
  await tapText('.form-foot .btn', 'Créer la règle');
  await pause(500);
  check('règle créée et listée', (await texts('.rule-row')).some((t) => t.includes('Factures') && t.includes('vient de tout')));
  await tapText('.toast button', 'Fermer');
  await (await page.$$('.rule-row .folder-switch')).at(-1).tap();
  await pause(500);
  check('règle désactivée', (await page.$('.rule-row.is-off')) !== null);

  // 13. Notifications : l'exemple suit le réglage.
  await tapText('.topbar .icon-btn', 'Retour');
  await tapText('.settings-menu button', 'Priorités');
  const normalRow = async () => (await texts('.outcomes tbody tr'))[2];
  const quietBefore = await normalRow();
  await tapText('.policy-head', 'Silencieuse');
  await tapText('.policy .switch-row', 'Avec un son');
  check('l’exemple suit la politique', quietBefore.includes('sans son') && (await normalRow()).includes('sonne'));

  // 14. Interopérabilité : jeton, webhook, action dans une conversation.
  await tapText('.topbar .icon-btn', 'Retour');
  await tapText('.settings-menu button', 'Interopérabilité');
  await tapText('.add-row', 'Ajouter un webhook');
  await page.type('.sheet input[type="url"]', 'pas une adresse');
  await tapText('.sheet .btn', 'Ajouter');
  check('adresse de webhook vérifiée', (await texts('.sheet .form-error'))[0].includes('adresse complète'));
  await page.$eval('.sheet input[type="url"]', (e) => e.select());
  await page.type('.sheet input[type="url"]', 'https://projets.exemple.fr/courrier');
  await tapText('.sheet .btn', 'Ajouter');
  await tapText('.line', 'projets.exemple.fr');
  await tapText('.sheet .btn', 'Envoyer un essai');
  check('webhook ajouté et essayé', (await texts('.test-row'))[0].includes('réussi'));
  await tapText('.sheet .icon-btn', 'Fermer');
  await page.evaluate((id) => window.__courrier.nav.go({ name: 'conversation', id }), convId);
  await page.waitForSelector('.conv-pills');
  await pause(500);
  const linksBefore = (await demoConv(convId)).links.length;
  await tapText('.conv-pills .pill', 'Créer une tâche');
  await pause(500);
  check('action externe : le lien se rattache', (await demoConv(convId)).links.length === linksBefore + 1 && (await page.$('.conv-pills a.pill')) !== null);

  // 15. Session expirée pendant l'écriture, puis premier lancement complet.
  await tapText('.conv-reply .btn', 'Répondre');
  await page.waitForSelector('.compose-body');
  await page.type('.compose-body', 'Texte à ne pas perdre');
  await page.evaluate(() => window.__courrier.store.sessionExpired());
  await page.waitForSelector('.lock-layer');
  await page.type('.lock-layer input[type="password"]', 'demo');
  await tapText('.lock-layer .btn', 'Se connecter');
  await pause(500);
  check('reconnexion sans perdre le texte', (await page.$('.lock-layer')) === null && (await page.$eval('.compose-body', (e) => e.value)).includes('ne pas perdre'));
  await tapText('.compose .icon-btn', 'Fermer et garder le brouillon');
  await page.evaluate(() => window.__courrier.nav.reset({ name: 'settings' }));
  await pause(300);
  await tapText('.settings-actions .btn', 'Revoir le premier lancement');
  await page.waitForSelector('.access');
  for (const field of await page.$$('.access input[type="password"]')) await field.type('demonstration');
  await tapText('.access .btn', 'Définir');
  await page.waitForSelector('.wizard input');
  await page.type('.wizard input', 'camille.martin@gmail.com');
  await tapText('.wizard .btn', 'Continuer');
  await page.type('.wizard .input-with-button input', 'faux');
  await tapText('.wizard .btn', 'Vérifier');
  check('erreur de connexion expliquée', (await texts('.checks'))[0].includes("mot de passe d'application"));
  await page.type('.wizard .input-with-button input', '-corrige');
  await tapText('.wizard .btn', 'Vérifier');
  await tapText('.wizard .btn', 'Ajouter ce compte');
  await page.waitForFunction(() => document.querySelector('.wizard-sync h2')?.textContent.endsWith('est prêt'), { timeout: 10_000 });
  await tapText('.wizard .btn', 'Ouvrir ma réception');
  await page.waitForSelector('.list .row');
  check('premier lancement jusqu’à la réception', (await ids()).length > 3, `${(await ids()).length} conversations`);
  check('aucune erreur de console, aucune requête réseau', problems.length === 0, problems.join(' | '));
} catch (error) {
  await page.screenshot({ path: '/tmp/journey-failure.png' });
  check('parcours interrompu', false, `${error.message} ${problems.join(' | ')}`);
}

// Page hébergée dans un cadre à bac à sable : le corps des messages doit rester lisible.
const server = createServer((req, res) => {
  res.setHeader('content-type', 'text/html; charset=utf-8');
  if (req.url === '/demo') res.end(readFileSync(DEMO_FILE));
  else {
    const flags = decodeURIComponent(req.url.slice(2));
    res.end(`<!doctype html><title>Hôte</title><style>*{margin:0}iframe{border:0;width:100vw;height:100vh}</style><iframe sandbox="${flags}" src="/demo"></iframe>`);
  }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
for (const flags of ['allow-scripts allow-same-origin', 'allow-scripts']) {
  const host = await openDemo(browser, { scale: 1, url: `${base}/?${encodeURIComponent(flags)}` });
  const real = () => host.problems.filter((p) => !p.includes(base) && !p.includes('favicon') && !p.includes('can escape its sandboxing'));
  try {
    const frame = await (await host.page.waitForSelector('iframe')).contentFrame();
    await frame.waitForSelector('.row');
    // Une conversation dont le dernier message est en HTML.
    const id = await frame.evaluate(async () => {
      const { demo } = window.__courrier;
      for (const c of (await demo.listConversations({ view: 'inbox', sort: 'heat', limit: 60 })).items) {
        const last = (await demo.getConversation(c.id)).messages.at(-1);
        if ((await demo.getMessage(last.id)).bodyHtml) return c.id;
      }
      return null;
    });
    await frame.evaluate((i) => window.__courrier.nav.go({ name: 'conversation', id: i }), id);
    const el = await frame.waitForSelector('.mail-frame');
    await pause(600);
    const inner = await el.contentFrame();
    const size = await el.boundingBox();
    const text = await inner.evaluate(() => document.body.innerText.trim().length);
    await host.page.screenshot({ path: `/tmp/sandbox-${flags.length}.png` });
    check(`cadre sandbox="${flags}"`, text > 20 && size.height > 60 && real().length === 0, `courrier HTML de ${text} caractères, ${Math.round(size.height)} px ${real().join(' | ')}`);
  } catch (error) {
    check(`cadre sandbox="${flags}"`, false, `${error.message} ${real().join(' | ')}`);
  }
  await host.page.close();
}
server.close();
await browser.close();
console.log(`${results.filter(Boolean).length} / ${results.length}`);
process.exitCode = results.every(Boolean) ? 0 : 1;
