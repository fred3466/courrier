// Preuve contre le vrai serveur : l'interface construite, servie par lui, pilotée dans Chrome.
//   Démo du serveur lancée à part, puis : node scripts/server-proof.mjs http://127.0.0.1:18099
import { launch, openDemo, pause } from './browser.mjs';

const base = process.argv[2] ?? 'http://127.0.0.1:18099';
const password = process.env.COURRIER_PASSWORD ?? 'courrier-demo';
const t0 = Date.now();
const results = [];
const check = (name, ok, detail = '') => {
  results.push(ok);
  console.log(`${ok ? '✓' : '✗'} ${((Date.now() - t0) / 1000).toFixed(0)} s ${name}${detail ? ` (${detail})` : ''}`);
};

const browser = await launch();
const context = await browser.createBrowserContext();
const { page, problems } = await openDemo({ newPage: () => context.newPage() }, { url: base, scale: 1 });
const missing = new Set();
const failed = [];
page.on('response', (r) => {
  if (!r.url().includes('/api/')) return;
  const path = `${r.request().method()} ${new URL(r.url()).pathname.replace(/^\/api\/v1/, '')}`;
  if (r.status() === 404) missing.add(path);
  else if (r.status() >= 400) failed.push(`${r.status()} ${path}`);
});
const texts = (sel) => page.$$eval(sel, (els) => els.map((e) => e.textContent.trim()));
const ids = () => page.$$eval('.list .row', (els) => els.map((e) => e.dataset.rowId));
const tapText = async (sel, text) => {
  const handle = await page.evaluateHandle((s, t) => [...document.querySelectorAll(s)].find((e) => e.textContent.trim().startsWith(t) || e.textContent.trim().endsWith(t) || e.getAttribute('aria-label') === t), sel, text);
  const el = handle.asElement();
  if (!el) throw new Error(`introuvable : ${sel} « ${text} »`);
  await el.scrollIntoView();
  await el.tap();
  await pause(500);
};
const login = async (value) => {
  await page.waitForSelector('.access input[type="password"]', { visible: true });
  await page.type('.access input[type="password"]', value);
  await tapText('.access .btn', 'Se connecter');
};

try {
  await login('pas-le-bon');
  await page.waitForSelector('.access .form-error');
  check('mauvais mot de passe refusé et expliqué', true, (await texts('.access .form-error'))[0]);
  await page.$eval('.access input[type="password"]', (e) => e.select());
  await login(password);
  await page.waitForSelector('.list .row', { timeout: 30_000 });
  await pause(1500);
  const list = await texts('.list .row');
  check('connexion puis réception unifiée', list.length > 3, `${list.length} conversations, ${(await texts('.account-chips button')).length - 1} comptes`);

  // Arrivée d'un courrier en direct (la démo du serveur en livre 45 s et 150 s après son lancement).
  await tapText('.filterbar .segmented button', 'Date');
  const received = () => page.evaluate(async () => (await (await fetch('/api/v1/messages?view=inbox&limit=100')).json()).items);
  const known = new Set((await received()).map((m) => m.id));
  const started = Date.now();
  let mail;
  while (!mail && Date.now() - started < 170_000) {
    await pause(1500);
    mail = (await received()).find((m) => !known.has(m.id));
  }
  await pause(1500);
  // Aucune action entre-temps : la ligne affichée doit porter l'extrait du nouveau message.
  const row = await page.evaluate((id) => document.querySelector(`.list .row[data-row-id="${id}"]`)?.textContent ?? '', mail?.conversationId);
  check('un courrier arrive en direct, sans recharger', !!mail && row.replace(/\s/g, ' ').includes(mail.snippet.replace(/\s/g, ' ').slice(0, 20)), `« ${mail?.subject} » après ${Math.round((Date.now() - started) / 1000)} s : ${row.slice(0, 60)}`);
  await tapText('.filterbar .segmented button', 'Chaleur');

  // Conversation, corps, réponse envoyée.
  await (await page.$$('.list .row'))[0].tap();
  await page.waitForSelector('.msg.is-open .msg-body');
  await page.waitForFunction(() => document.querySelector('.mail-frame, .mail-text'), { timeout: 15_000 });
  const title = (await texts('.conv-intro h1'))[0];
  const path = await page.evaluate(() => location.pathname);
  check('lire une conversation', !!title && path.startsWith('/c/'), `« ${title} », ${path.slice(0, 8)}…`);
  const before = Number.parseInt((await texts('.conv-head-count'))[0], 10);
  await tapText('.conv-reply .btn', 'Répondre');
  await page.waitForSelector('.compose-body');
  const stamp = `Preuve ${Date.now()}`;
  await page.focus('.compose-body');
  await page.keyboard.down('Control');
  await page.keyboard.press('Home');
  await page.keyboard.up('Control');
  await page.keyboard.type(`${stamp} : bien reçu.`);
  await tapText('.send-btn', 'Envoyer');
  await page.waitForSelector('.conv-scroll', { timeout: 20_000 });
  await page.waitForFunction((s) => document.querySelector('.conv-scroll')?.textContent.includes(s), { timeout: 20_000 }, stamp);
  await pause(1500);
  const after = Number.parseInt((await texts('.conv-head-count'))[0], 10);
  check("la réponse envoyée rejoint la conversation, une seule fois", after === before + 1, `${before} → ${after} messages`);
  await page.goBack();
  await page.waitForSelector('.list .row');
  check('le bouton retour du navigateur revient à la liste', (await page.evaluate(() => location.pathname)) === '/');

  // Libellé, puis règle créée depuis un message, avec aperçu ; elle doit alimenter le libellé.
  const api = (path) => page.evaluate(async (p) => (await fetch(`/api/v1${p}`)).json(), path);
  const labelName = `Preuve ${Date.now() % 100000}`;
  await tapText('.bottom-nav button', 'Libellés');
  await tapText('.topbar .icon-btn', 'Nouveau libellé');
  await page.type('.sheet .input-with-swatch input', labelName);
  await tapText('.sheet .btn', 'Créer');
  await pause(500);
  check('créer un libellé', (await texts('.label-row')).some((t) => t.includes(labelName)));
  await tapText('.bottom-nav button', 'Réception');
  await page.waitForSelector('.list .row');
  const syndic = await page.evaluateHandle(() => [...document.querySelectorAll('.list .row')].find((r) => r.textContent.includes('Hélène Marchand')) ?? document.querySelector('.list .row'));
  await syndic.asElement().tap();
  await page.waitForSelector('.msg.is-open .msg-body');
  await tapText('.conv-head .icon-btn', 'Autres actions');
  await tapText('.sheet .menu-item', 'Créer une règle');
  await page.waitForSelector('.rule-preview li', { timeout: 10_000 });
  await page.waitForFunction(() => /^\d+ message/.test(document.querySelector('.rule-count')?.textContent ?? ''), { timeout: 10_000 });
  const proposed = (await texts('.rule-live'))[0];
  // On élargit : tout le courrier de ces interlocuteurs, quel que soit le sujet.
  await tapText('.rule-block .icon-btn', 'Retirer la condition Sujet');
  await pause(900);
  const caught = Number.parseInt((await texts('.rule-count'))[0], 10);
  await tapText('.segmented button', 'Libellé');
  await tapText('.toggles button', labelName);
  check('règle depuis un message, aperçu en direct', caught > 0, `${proposed.slice(0, 80)}… puis ${caught} messages`);
  await tapText('.form-foot .btn', 'Créer la règle');
  await page.waitForSelector('.conv-head', { timeout: 10_000 });
  await pause(1200);
  const label = (await api('/labels')).find((l) => l.name === labelName);
  check('la règle alimente le libellé', label.conversationCount > 0 && label.ruleCount === 1 && (await texts('.conv-labels .chip')).includes(labelName), `${label.conversationCount} conversations`);

  // Priorité et couleur.
  const openId = decodeURIComponent((await page.evaluate(() => location.pathname)).slice(3));
  await (await page.$('.conv-pills .pill')).tap();
  await pause(400);
  await tapText('.sheet .menu-item', 'Urgente');
  await tapText('.conv-pills .pill', 'Couleur');
  await tapText('.sheet .segmented button', 'Choisie');
  await tapText('.sheet .swatch', 'Couleur #9333ea');
  await tapText('.sheet .icon-btn', 'Fermer');
  await pause(500);
  const colored = await api(`/conversations/${openId}`);
  check('changer priorité et couleur', colored.priority === 4 && colored.effectiveColor === '#9333ea' && (await page.$eval('.conv-head', (e) => getComputedStyle(e).backgroundColor)) === 'rgb(147, 51, 234)');
  await tapText('.conv-head .icon-btn', 'Retour');

  // Fusion : la conversation gardée est la plus ancienne, pas forcément la première choisie.
  await page.waitForSelector('.list .row');
  await pause(500);
  const total = (await ids()).length;
  const [first, second] = [(await ids())[1], (await ids())[2]];
  const counts = [(await api(`/conversations/${first}`)).messageCount, (await api(`/conversations/${second}`)).messageCount];
  await (await page.$$('.list .row .avatar'))[1].tap();
  await pause(200);
  await (await page.$$('.list .row'))[2].tap();
  await tapText('.topbar .icon-btn', 'Fusionner');
  await tapText('.dialog .btn', 'Fusionner');
  await pause(900);
  await tapText('.toast button', 'Ouvrir');
  await page.waitForSelector('.conv-head-count');
  await pause(500);
  const mergedCount = Number.parseInt((await texts('.conv-head-count'))[0], 10);
  check('fusionner, puis suivre la conversation gardée', mergedCount === counts[0] + counts[1], `${counts.join(' + ')} = ${mergedCount}`);
  await tapText('.conv-head .icon-btn', 'Retour');
  await pause(500);
  check('la liste compte une conversation de moins', (await ids()).length === total - 1);

  // Recherche plein texte, sans accent.
  await tapText('.topbar .icon-btn', 'Rechercher');
  await page.keyboard.type('refection');
  await pause(900);
  const hits = await texts('.list .row');
  check('rechercher sans accent', hits.length > 0 && hits.length < total, `${hits.length} résultat(s)`);
  await tapText('.topbar .icon-btn', 'Fermer la recherche');

  // Jeton, webhook refusé proprement, notifications.
  await tapText('.bottom-nav button', 'Réglages');
  await tapText('.settings-menu button', 'Interopérabilité');
  await tapText('.add-row', 'Créer un jeton');
  await page.type('.sheet input', 'Preuve');
  await tapText('.sheet .btn', 'Créer le jeton');
  const token = (await texts('.secret'))[0] ?? '';
  const bearer = await page.evaluate(async (t) => (await fetch('/api/v1/overview', { credentials: 'omit', headers: { Authorization: `Bearer ${t}` } })).status, token);
  check('jeton affiché une fois, et valable', token.length > 20 && bearer === 200);
  await tapText('.sheet .btn', "J'ai copié");
  await tapText('.topbar .icon-btn', 'Retour');

  // Brouillon, et session expirée pendant l'écriture.
  await tapText('.bottom-nav button', 'Écrire un message');
  await page.waitForSelector('.compose-body');
  await page.type('.compose-subject', `Brouillon ${stamp}`);
  await page.waitForFunction(() => document.querySelector('.compose .topbar p')?.textContent.startsWith('Enregistré'), { timeout: 10_000 });
  const cookies = await context.cookies();
  await context.deleteCookie(...cookies);
  await page.type('.compose-body', 'Texte écrit après expiration.');
  await page.waitForSelector('.lock-layer', { timeout: 10_000 });
  check('session expirée : la connexion se superpose', (await page.$eval('.compose-body', (e) => e.value)).includes('après expiration'));
  await login(password);
  await page.waitForFunction(() => !document.querySelector('.lock-layer') && document.querySelector('.compose .topbar p')?.textContent.startsWith('Enregistré'), { timeout: 10_000 });
  await tapText('.compose .icon-btn', 'Fermer et garder le brouillon');
  await tapText('.bottom-nav button', 'Brouillons');
  await pause(700);
  const draft = (await texts('.draft-row')).find((t) => t.includes(stamp));
  check('le texte écrit pendant la coupure est enregistré', !!draft && draft.includes('après expiration'));

  // Réglage conservé après rechargement.
  await tapText('.bottom-nav button', 'Réglages');
  await tapText('.settings-menu button', 'Affichage');
  await tapText('button', 'Thème, densité, échelle du texte');
  await tapText('.segmented button', 'Compacte');
  await pause(900);
  await page.reload();
  await page.waitForSelector('.list .row');
  check('réglage conservé après rechargement', (await page.$('.row.density-compact')) !== null);

  // Les autres rubriques restent utilisables, même si une route manque.
  for (const name of ['Comptes', 'Règles', 'Priorités', 'Interopérabilité']) {
    await tapText('.bottom-nav button', 'Réglages');
    await tapText('.settings-menu button', name);
    await pause(700);
    const text = await page.$eval('.settings-scroll', (e) => e.innerText);
    console.log(`  ${name} : ${text.replace(/\s+/g, ' ').slice(0, 150)}`);
    check(`rubrique ${name}`, text.length > 20 && !text.includes('pas encore disponible'));
    await tapText('.topbar .icon-btn', 'Retour');
  }

  // Service worker et manifeste.
  const pwa = await page.evaluate(async () => {
    const reg = await navigator.serviceWorker.ready;
    const keys = await caches.keys();
    const cached = (await Promise.all(keys.map(async (k) => (await (await caches.open(k)).keys()).map((r) => new URL(r.url).pathname)))).flat();
    return { active: !!reg.active, cached, manifest: (await fetch('/manifest.webmanifest')).ok };
  });
  check('application installable, sans /api en cache', pwa.active && pwa.manifest && pwa.cached.length >= 5 && !pwa.cached.some((p) => p.startsWith('/api')), `${pwa.cached.length} fichiers`);

  await tapText('.bottom-nav button', 'Réception');
  await page.setOfflineMode(true);
  await page.reload();
  await page.waitForSelector('.app');
  await pause(1000);
  check('hors ligne : la coquille s’affiche', (await page.$eval('.app', (e) => e.innerText)).includes('injoignable'));
  await page.setOfflineMode(false);
  await page.waitForSelector('.list .row', { timeout: 15_000 }).catch(() => {});
  check('retour en ligne : reprise automatique', (await page.$('.list .row')) !== null);
} catch (error) {
  await page.screenshot({ path: '/tmp/proof-failure.png' });
  check('parcours interrompu', false, error.message);
}
const unexpected = problems.filter((p) => p.startsWith('exception') || (p.startsWith('réseau') && !p.includes(base)));
check('aucune exception, aucune requête vers l’extérieur', unexpected.length === 0, unexpected.join(' | '));
console.log('Routes absentes (404) :', [...missing].join(', ') || 'aucune');
console.log('Autres refus :', [...new Set(failed)].join(', ') || 'aucun');
await browser.close();
console.log(`${results.filter(Boolean).length} / ${results.length}`);
process.exitCode = results.every(Boolean) ? 0 : 1;
