/** Abonnement de cet appareil aux notifications push. Absent de l'aperçu autonome. */
import type { ApiClient } from '@courrier/shared';
import { STANDALONE } from '../api/client';

export type PushState = 'loading' | 'demo' | 'insecure' | 'unsupported' | 'server' | 'denied' | 'off' | 'on';

function decodeKey(key: string): Uint8Array<ArrayBuffer> {
  const raw = atob(key.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(key.length / 4) * 4, '='));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

async function registration(): Promise<ServiceWorkerRegistration | null> {
  if (STANDALONE || !('serviceWorker' in navigator)) return null;
  return (await navigator.serviceWorker.getRegistration()) ?? null;
}

export async function readPushState(client: ApiClient, demo: boolean): Promise<{ state: PushState; key: string | null }> {
  if (STANDALONE || demo) return { state: 'demo', key: null };
  if (!window.isSecureContext) return { state: 'insecure', key: null };
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return { state: 'unsupported', key: null };
  let key: string | null = null;
  try {
    key = (await client.getPushPublicKey()).publicKey;
  } catch {
    // Traité comme un serveur sans notifications push.
  }
  if (!key) return { state: 'server', key };
  if (Notification.permission === 'denied') return { state: 'denied', key };
  const reg = await registration();
  if (!reg) return { state: 'unsupported', key };
  return { state: (await reg.pushManager.getSubscription()) && Notification.permission === 'granted' ? 'on' : 'off', key };
}

export async function enablePush(client: ApiClient, key: string): Promise<PushState> {
  if (STANDALONE) return 'demo';
  const permission = await Notification.requestPermission();
  if (permission === 'denied') return 'denied';
  if (permission !== 'granted') return 'off';
  const reg = await navigator.serviceWorker.ready;
  const subscription = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: decodeKey(key) }));
  const json = subscription.toJSON();
  await client.subscribePush({ endpoint: subscription.endpoint, keys: { p256dh: json.keys?.['p256dh'] ?? '', auth: json.keys?.['auth'] ?? '' } });
  return 'on';
}

export async function disablePush(client: ApiClient): Promise<void> {
  const subscription = await (await registration())?.pushManager.getSubscription();
  if (!subscription) return;
  await client.unsubscribePush(subscription.endpoint);
  await subscription.unsubscribe();
}
