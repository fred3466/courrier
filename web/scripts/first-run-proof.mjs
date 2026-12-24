// Premier lancement contre le vrai serveur : mot de passe d'accès, assistant, vérification, première synchro.
//   node scripts/first-run-proof.mjs <adresse de l'instance vide> <adresse e-mail> <port IMAP> <port SMTP>
// Le mot de passe du compte de test est lu dans TEST_MAIL_PASSWORD (serveurs locaux de la démo).
import { launch, openDemo, pause } from './browser.mjs';

const [base, email, imapPort, smtpPort] = process.argv.slice(2);
const access = 'acces-de-test-local';
const results = [];
const check = (name, ok, detail = '') => {
  results.push(ok);
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` (${detail})` : ''}`);
};
const browser = await launch();
const { page, problems } = await openDemo(browser, { url: base, scale: 1 });
const text = (sel) => page.$eval(sel, (e) => e.innerText.replace(/\s+/g, ' ').trim()).catch(() => '');
const tapText = async (sel, t) => {
  const el = (await page.evaluateHandle((s, x) => [...document.querySelectorAll(s)].find((e) => e.textContent.trim().startsWith(x)), sel, t)).asElement();
  if (!el) throw new Error(`introuvable : ${sel} « ${t} »`);
  await el.scrollIntoView();
  await el.tap();
  await pause(400);
};
const fill = async (sel, value) => {
  await page.$eval(sel, (e) => e.scrollIntoView({ block: 'center' }));
  await page.click(sel, { clickCount: 3 });
  await page.type(sel, value);
};
try {
  await page.waitForSelector('.access');
  check('premier lancement proposé', (await text('.access h1')).startsWith('Bienvenue'));
  const fields = await page.$$('.access input[type="password"]');
  await fields[0].type(access);
  await fields[1].type(`${access}x`);
  await tapText('.access .btn', 'Définir');
  check('saisies différentes refusées', (await text('.access .form-error')).includes('différentes'));
  await fields[1].press('Backspace');
  await tapText('.access .btn', 'Définir');
  await page.waitForSelector('.wizard', { timeout: 10_000 });
  check("sans compte, l'assistant tient lieu d'accueil", (await text('.wizard h2')).startsWith('Commençons'));

  await page.type('.wizard input[type="email"]', email);
  await tapText('.wizard .btn', 'Continuer');
  await page.waitForSelector('.found', { timeout: 60_000 });
  check('détection', true, await text('.found'));
  if (!(await page.$('.more[open]'))) await tapText('.more summary', 'Réglages avancés');
  const hosts = await page.$$('.endpoint-host input');
  for (const [i, port] of [imapPort, smtpPort].entries()) {
    await page.$$eval('.endpoint-host input', (els, n) => els[n].select(), i);
    await hosts[i].type('127.0.0.1');
    await (await page.$$('.endpoint select'))[i].select('none');
    const portField = (await page.$$('.endpoint input[inputmode="numeric"]'))[i];
    await portField.click({ clickCount: 3 });
    await portField.type(port);
  }
  await fill('.wizard .input-with-button input', 'mauvais-mot-de-passe');
  await tapText('.wizard .btn', 'Vérifier');
  await page.waitForSelector('.checks', { timeout: 30_000 });
  check('mauvais mot de passe du compte expliqué', (await text('.checks')).includes('refusé'), await text('.checks'));
  await fill('.wizard .input-with-button input', process.env.TEST_MAIL_PASSWORD ?? '');
  await tapText('.wizard .btn', 'Vérifier');
  await page.waitForFunction(() => document.querySelector('.wizard h2')?.textContent === 'Connexion réussie', { timeout: 30_000 });
  check('connexion IMAP et SMTP vérifiée', true);
  if (!(await page.$eval('.wizard input[autocomplete="name"]', (e) => e.value))) await page.type('.wizard input[autocomplete="name"]', 'Camille Dubois');
  await tapText('.wizard .btn', 'Ajouter ce compte');
  await page.waitForSelector('.wizard-sync', { timeout: 30_000 });
  await page.waitForFunction(() => document.querySelector('.wizard-sync h2')?.textContent.endsWith('est prêt'), { timeout: 60_000 });
  check('première synchronisation suivie jusqu’au bout', true, await text('.wizard-sync h2'));
  await tapText('.wizard .btn', 'Ouvrir ma réception');
  await page.waitForSelector('.list .row', { timeout: 10_000 });
  check('la réception est remplie', true, `${(await page.$$('.list .row')).length} conversations`);

  // Fiche du compte : signature, dossiers, désactivation, déconnexion.
  await tapText('.bottom-nav button', 'Réglages');
  await tapText('.settings-menu button', 'Comptes');
  await page.tap('.item');
  await page.waitForSelector('.folder');
  await page.type('.settings-group textarea', 'Camille, depuis la preuve');
  await tapText('.form-foot .btn', 'Enregistrer');
  await pause(800);
  const account = await page.evaluate(async () => (await (await fetch('/api/v1/accounts')).json())[0]);
  check('signature enregistrée', account.signature === 'Camille, depuis la preuve', `${(await page.$$('.folder')).length} dossiers`);
  await page.reload();
  await page.waitForSelector('.list .row, .settings-menu');
  await tapText('.bottom-nav button', 'Réglages');
  await tapText('.settings-actions .btn', 'Se déconnecter');
  await page.waitForSelector('.access h1');
  check('déconnexion', (await text('.access h1')) === 'Courrier');
} catch (error) {
  await page.screenshot({ path: '/tmp/first-run-failure.png' });
  check('parcours interrompu', false, `${error.message} ${await text('.form-error')}`);
}
const unexpected = problems.filter((p) => p.startsWith('exception'));
check('aucune exception', unexpected.length === 0, unexpected.join(' | '));
await browser.close();
console.log(`${results.filter(Boolean).length} / ${results.length}`);
process.exitCode = results.every(Boolean) ? 0 : 1;
