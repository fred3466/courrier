// Service worker contre le vrai serveur : une charge push affiche une notification, et un appui ouvre la conversation.
//   node scripts/push-proof.mjs http://127.0.0.1:18099
import { launch, pause } from './browser.mjs';

const base = process.argv[2] ?? 'http://127.0.0.1:18099';
const browser = await launch();
await browser.defaultBrowserContext().overridePermissions(base, ['notifications']);
const page = await browser.newPage();
await page.setViewport({ width: 360, height: 780, isMobile: true, hasTouch: true });
await page.goto(base);
await page.type('.access input[type="password"]', process.env.COURRIER_PASSWORD ?? 'courrier-demo');
await page.keyboard.press('Enter');
await page.waitForSelector('.list .row');
await page.evaluate(() => navigator.serviceWorker.ready);
const id = await page.$eval('.list .row', (e) => e.dataset.rowId);

const cdp = await page.createCDPSession();
const registration = new Promise((r) => cdp.on('ServiceWorker.workerRegistrationUpdated', (e) => e.registrations[0] && r(e.registrations[0].registrationId)));
await cdp.send('ServiceWorker.enable');
await cdp.send('ServiceWorker.deliverPushMessage', {
  origin: base,
  registrationId: await registration,
  data: JSON.stringify({ title: 'Hélène Marchand', body: 'Devis à valider', tag: id, url: `/c/${id}`, priority: 4, silent: false, requireInteraction: true }),
});
await pause(800);
const shown = await page.evaluate(async () => (await (await navigator.serviceWorker.ready).getNotifications()).map((n) => ({ title: n.title, stays: n.requireInteraction, url: n.data.url })));
console.log(shown.length === 1 && shown[0].stays ? '✓' : '✗', 'notification affichée', JSON.stringify(shown));
const worker = await (await browser.waitForTarget((t) => t.type() === 'service_worker')).worker();
await worker.evaluate(async () => {
  const [notification] = await self.registration.getNotifications();
  self.dispatchEvent(new NotificationEvent('notificationclick', { notification }));
});
await pause(1200);
const opened = await page.evaluate(() => ({ path: location.pathname, open: !!document.querySelector('.conv-head') }));
console.log(opened.open && opened.path === `/c/${id}` ? '✓' : '✗', 'appui : la conversation s’ouvre sans rechargement', opened.path.slice(0, 8));
await page.goto(`${base}/`);
await page.waitForSelector('.bottom-nav');
await page.evaluate(() => [...document.querySelectorAll('.bottom-nav button')].at(-1).click());
await pause(400);
await page.evaluate(() => [...document.querySelectorAll('.settings-menu button')].find((b) => b.textContent.includes('Priorités')).click());
await pause(1200);
console.log('État de l’appareil :', await page.$eval('.device', (e) => e.innerText.replace(/\s+/g, ' ')));
await browser.close();
