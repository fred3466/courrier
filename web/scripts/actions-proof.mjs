// Parcours qui agissent, contre le vrai serveur en démonstration : balayages, scission, envoi avec pièce jointe,
// surcharge de notification, webhook signé, action externe, ordre des règles.
//   COURRIER_PORT=18099 COURRIER_DATA_DIR=<dossier vide> node ../server/dist/index.js --demo
//   node scripts/actions-proof.mjs http://127.0.0.1:18099 [dossier des captures]
import { createHmac } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launch, openDemo, overflowing, pause } from './browser.mjs';

const base = process.argv[2] ?? 'http://127.0.0.1:18099';
const shots = process.argv[3];
if (shots) mkdirSync(shots, { recursive: true });
const password = process.env.COURRIER_PASSWORD ?? 'courrier-demo';
const results = [];
const check = (name, ok, detail = '') => {
  results.push(ok);
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` (${detail})` : ''}`);
};

const nodemailer = createRequire(new URL('../../server/package.json', import.meta.url))('nodemailer');

// Le logiciel d'en face : reçoit webhooks et actions, répond un lien à l'action.
const calls = [];
const peer = createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const body = Buffer.concat(chunks).toString('utf8');
    calls.push({ path: req.url, headers: req.headers, body, json: JSON.parse(body) });
    res.setHeader('content-type', 'application/json');
    res.end(req.url === '/taches' ? JSON.stringify({ link: { kind: 'tâche', externalId: 'T-42', title: 'Tâche 42', url: 'http://127.0.0.1/taches/42' } }) : '{}');
  });
});
await new Promise((r) => peer.listen(0, '127.0.0.1', r));
const peerUrl = `http://127.0.0.1:${peer.address().port}`;

const browser = await launch();
const { page, problems } = await openDemo(browser, { url: base, scale: 2 });
const texts = (sel) => page.$$eval(sel, (els) => els.map((e) => e.textContent.trim()));
const ids = () => page.$$eval('.list .row', (els) => els.map((e) => e.dataset.rowId));
const api = (path, method = 'GET', body) =>
  page.evaluate(
    async (p, m, b) => {
      const r = await fetch(`/api/v1${p}`, { method: m, headers: { 'X-Requested-With': 'courrier', ...(b ? { 'Content-Type': 'application/json' } : {}) }, body: b ? JSON.stringify(b) : undefined });
      return r.status === 204 ? null : r.json();
    },
    path, method, body,
  );
const until = async (what, probe, ms = 15_000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await probe();
    if (v) return v;
    if (Date.now() > end) throw new Error(`délai dépassé : ${what}`);
    await pause(200);
  }
};
const tapText = async (sel, text) => {
  const handle = await page.evaluateHandle((s, t) => [...document.querySelectorAll(s)].find((e) => e.textContent.trim().startsWith(t) || e.getAttribute('aria-label') === t), sel, text);
  const el = handle.asElement();
  if (!el) throw new Error(`introuvable : ${sel} « ${text} »`);
  await el.scrollIntoView();
  await el.tap();
  await pause(450);
};
const fill = async (placeholder, value) => {
  const sel = `.sheet input[placeholder^="${placeholder}"]`;
  await page.$eval(sel, (e) => e.scrollIntoView({ block: 'center' }));
  await page.click(sel, { clickCount: 3 });
  await page.type(sel, value);
};
const shot = async (name) => {
  if (shots) await page.screenshot({ path: join(shots, `${name}.png`) });
  const over = await overflowing(page);
  if (over.length) check(`rien ne dépasse : ${name}`, false, over.join(', '));
};
const swipe = async (id, dx) => {
  const box = await (await page.$(`.list .row[data-row-id="${id}"]`)).boundingBox();
  const [x, y] = [dx < 0 ? box.x + box.width - 60 : box.x + 60, box.y + box.height / 2];
  await page.touchscreen.touchStart(x, y);
  for (let i = 1; i <= 8; i++) {
    await page.touchscreen.touchMove(x + (dx * i) / 8, y);
    await pause(16);
  }
  await page.touchscreen.touchEnd();
  await pause(700);
};
const section = async (name) => {
  await tapText('.bottom-nav button', 'Réglages');
  await tapText('.settings-menu button', name);
};

try {
  await page.waitForSelector('.access input[type="password"]', { visible: true });
  await page.type('.access input[type="password"]', password);
  await tapText('.access .btn', 'Se connecter');
  await page.waitForSelector('.list .row', { timeout: 30_000 });
  await pause(1500);
  await shot('reception');

  // Balayages : droite = lu / non lu, gauche = archiver, puis annuler.
  const list = (await api('/conversations?view=inbox&limit=100')).items;
  const unread = list.find((c) => c.unreadCount > 0);
  await swipe(unread.id, 150);
  await until('lu', async () => (await api(`/conversations/${unread.id}`)).unreadCount === 0);
  check('balayer à droite marque comme lu', true, unread.title);
  await swipe(unread.id, 150);
  check('balayer encore remet en non lu', (await api(`/conversations/${unread.id}`)).unreadCount > 0);
  const gone = (await ids()).find((id) => id !== unread.id);
  await swipe(gone, -150);
  await until('archivée', async () => !(await api(`/conversations/${gone}`)).inInbox);
  check('balayer à gauche archive', !(await ids()).includes(gone));
  await shot('archivee');
  await tapText('.toast button', 'Annuler');
  await until('revenue', async () => (await api(`/conversations/${gone}`)).inInbox);
  await until('ligne revenue', async () => (await ids()).includes(gone));
  check('« Annuler » la ramène', true);

  // Scission.
  const long = list.filter((c) => c.messageCount >= 3).sort((a, b) => b.messageCount - a.messageCount)[0];
  await (await page.$(`.list .row[data-row-id="${long.id}"]`)).tap();
  await page.waitForSelector('.conv-head');
  await pause(800);
  await shot('conversation');
  await tapText('.conv-head .icon-btn', 'Autres actions');
  await tapText('.sheet .menu-item', 'Sortir des messages');
  const picks = await page.$$('.msg input[type="checkbox"], .msg [role="checkbox"], .msg.is-picking, .msg-head');
  await picks[0].scrollIntoView();
  await picks[0].tap();
  await pause(300);
  await shot('scission');
  await tapText('.is-split .btn', 'Sortir 1 message');
  await until('scission', async () => (await api(`/conversations/${long.id}`)).messageCount === long.messageCount - 1);
  check('scinder une conversation', true, `${long.messageCount} messages, puis ${long.messageCount - 1} et 1`);
  await page.goto(base);
  await page.waitForSelector('.list .row');

  // Libellé jamais notifié, et libellé toujours notifié : par l'interface.
  for (const [name, mode] of [['Silencieux', 'Jamais'], ['Bruyant', 'Sur mesure']]) {
    await tapText('.bottom-nav button', 'Libellés');
    await tapText('.topbar .icon-btn', 'Nouveau libellé');
    await page.type('.sheet .input-with-swatch input', name);
    await tapText('.sheet .segmented button', mode);
    if (name === 'Bruyant') await shot('libelle-notification');
    await tapText('.sheet .btn', 'Créer');
    await pause(400);
  }
  const labels = await api('/labels');
  const byName = (n) => labels.find((l) => l.name === n);
  check('surcharge de notification par libellé, enregistrée', byName('Silencieux').notify.enabled === false && byName('Bruyant').notify.enabled === true);
  const settings = await api('/settings');
  // Heures de silence permanentes : seul un libellé qui les franchit doit passer.
  await api('/settings', 'PATCH', { notifications: { quietHours: { enabled: true, start: '00:00', end: '23:59' } } });
  await api(`/labels/${byName('Bruyant').id}`, 'PATCH', { notify: { ...byName('Bruyant').notify, enabled: true, bypassQuietHours: true } });
  const subject = (value) => ({ match: 'all', subject: { mode: 'contains', value } });
  for (const n of ['Silencieux', 'Bruyant']) await api('/rules', 'POST', { name: n, conditions: subject(n.toLowerCase()), target: { kind: 'label', labelId: byName(n).id, scope: 'conversation' } });

  // Webhook signé, saisi dans l'interface.
  await section('Interopérabilité');
  await tapText('.add-row', await page.$$eval('.add-row', (els) => els.map((e) => e.textContent.trim())[1]));
  await fill('https://projets.exemple.fr/courrier', `${peerUrl}/hook`);
  await fill('Gestion de projets', 'Essai');
  await page.$$eval('.sheet .input-row', (rows) => rows.find((r) => r.textContent.startsWith('Clé de signature')).querySelector('input').focus());
  await page.keyboard.type('cle-de-test');
  await shot('webhook');
  await tapText('.sheet .btn', 'Ajouter');
  await pause(500);
  const [hook] = await api('/webhooks');
  check('webhook créé dans l’interface', hook?.url === `${peerUrl}/hook` && hook.hasSecret, hook?.events.join(', '));
  await api(`/webhooks/${hook.id}`, 'PATCH', { events: ['message.received', 'message.sent', 'conversation.label_added'] });

  // Action externe.
  await tapText('.add-row', await page.$$eval('.add-row', (els) => els.map((e) => e.textContent.trim())[2]));
  await fill('Créer une tâche', 'Créer une tâche');
  await fill('projets', 'projets');
  await fill('https://projets.exemple.fr/taches', `${peerUrl}/taches`);
  await tapText('.sheet .btn', 'Ajouter');
  check('action externe créée', (await api('/external-actions'))[0]?.url === `${peerUrl}/taches`);

  // Un vrai envoi d'un compte à l'autre, avec pièce jointe : bouton bloqué pendant l'ajout, un seul message malgré le double appui.
  const accounts = await api('/accounts');
  const target = accounts[1];
  await tapText('.topbar .icon-btn', 'Retour');
  const write = async (title, file) => {
    await tapText('.bottom-nav button', 'Écrire un message');
    await page.waitForSelector('.compose-body');
    await page.type('.compose input[type="email"], .compose .address-field input, .compose-line input', target.email);
    await page.keyboard.press('Enter');
    await page.type('.compose-subject', title);
    await page.type('.compose-body', `Texte de « ${title} ».`);
    if (file) {
      await (await page.$('.compose input[type="file"]')).uploadFile(file);
      await page.waitForFunction(() => /note/.test(document.querySelector('.compose')?.textContent ?? ''), { timeout: 10_000 });
    }
    await pause(500);
  };
  const file = join(tmpdir(), 'note de réunion été.txt');
  writeFileSync(file, 'Compte rendu : été.');
  const sentTitle = `Bruyant dossier ${Date.now() % 1e6}`;
  await write(sentTitle, file);
  await shot('ecriture');
  await page.evaluate(() => {
    const b = document.querySelector('.send-btn');
    b.click();
    b.click();
  });
  await until('envoi', async () => (await api('/messages?view=sent')).items.some((m) => m.subject === sentTitle), 20_000);
  const arrived = await until('réception', async () => (await api('/messages?view=inbox')).items.find((m) => m.subject === sentTitle), 20_000);
  await pause(1500);
  const sentCopies = (await api('/messages?view=sent&limit=100')).items.filter((m) => m.subject === sentTitle);
  const detail = await api(`/messages/${arrived.id}`);
  check('double appui : un seul envoi, reçu avec sa pièce jointe', sentCopies.length === 1 && detail.attachments[0]?.filename === 'note de réunion été.txt', detail.attachments.map((a) => a.filename).join());

  // Courrier d'un inconnu, déposé par le serveur SMTP de la démonstration (identifiants fictifs de demo/corpus.ts).
  const smtp = nodemailer.createTransport({ host: '127.0.0.1', port: accounts[0].smtp.port, secure: false, ignoreTLS: true, auth: { user: accounts[0].username, pass: 'demo-perso' } });
  const stranger = async (title) => {
    await smtp.sendMail({ from: 'Paul Inconnu <paul@inconnu-exemple.fr>', to: target.email, subject: title, text: 'Bonjour.' });
    return until(`arrivée de ${title}`, async () => (await api('/messages?view=inbox')).items.find((m) => m.subject === title));
  };
  const [loud, quiet, plain] = ['Bruyant', 'Silencieux', 'Ordinaire'].map((n) => `${n} ${Date.now() % 1e6}`);
  await stranger(loud);
  const toast = await until('notification', async () => (await texts('.toast')).find((t) => t.includes(loud)), 8000).catch(() => null);
  check('« Bruyant » notifie malgré les heures de silence', !!toast, toast ?? '');
  await stranger(quiet);
  await stranger(plain);
  await pause(1500);
  check('« Silencieux » et le courrier ordinaire se taisent', !(await texts('.toast')).some((t) => t.includes(quiet) || t.includes(plain)));

  const signed = calls.filter((c) => c.path === '/hook');
  const good = signed.every((c) => c.headers['x-courrier-signature'] === `sha256=${createHmac('sha256', 'cle-de-test').update(c.body).digest('hex')}`);
  const events = [...new Set(signed.map((c) => c.json.event))].sort();
  check('webhook : événements reçus, signatures justes', good && events.join() === 'conversation.label_added,message.received,message.sent', events.join(', '));

  await page.goto(`${base}/c/${arrived.conversationId}`);
  await page.waitForSelector('.conv-pills');
  await pause(800);
  await shot('conversation-piece-jointe');
  await tapText('.conv-pills button', 'Créer une tâche');
  await until('lien', async () => (await api(`/conversations/${arrived.conversationId}`)).links.length === 1);
  await pause(400);
  await shot('action-externe');
  check('action externe : conversation envoyée, lien rattaché', calls.some((c) => c.path === '/taches' && c.json.conversation?.id === arrived.conversationId) && (await texts('.conv-pills')).some((t) => t.includes('Tâche 42')));

  // Ordre des règles.
  await page.goto(base);
  await page.waitForSelector('.list .row');
  await section('Règles');
  await pause(500);
  const before = (await api('/rules')).map((r) => r.id);
  await tapText('.rules-arrange', 'Réordonner');
  await shot('regles-ordre');
  const ups = await page.$$('.rule-row .label-move button');
  const size = await ups[1].boundingBox();
  await ups[1].tap();
  await until('ordre', async () => (await api('/rules'))[0].id === before[1]);
  check('réordonner les règles au doigt', size.width >= 40 && size.height >= 40, `bouton de ${Math.round(size.width)} × ${Math.round(size.height)}`);
  await tapText('.rules-arrange', 'Terminé');
  await api('/settings', 'PATCH', { notifications: { quietHours: settings.notifications.quietHours } });
} catch (error) {
  await page.screenshot({ path: '/tmp/actions-failure.png' });
  check('parcours interrompu', false, error.message);
}
const unexpected = problems.filter((p) => p.startsWith('exception') || (p.startsWith('réseau') && !p.includes(base)));
check('aucune exception, aucune requête vers l’extérieur', unexpected.length === 0, unexpected.join(' | '));
await browser.close();
peer.close();
console.log(`${results.filter(Boolean).length} / ${results.length}`);
process.exitCode = results.every(Boolean) ? 0 : 1;
