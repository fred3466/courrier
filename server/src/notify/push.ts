/** Envoi Web Push. `PushSender` est injectable (`ContextDeps.push`) : les tests n'atteignent aucun service réel. */
import * as webpush from 'web-push';
import type { PushSubscriptionInput } from '@courrier/shared';
import { errorMessage } from '../util';

export interface PushOptions {
  urgency: 'low' | 'normal' | 'high';
  /** Un message non encore remis est remplacé par le suivant du même sujet (32 caractères base64url au plus). */
  topic?: string;
  /** Durée de garde par le service push, en secondes. */
  ttl: number;
  vapid: { subject: string; publicKey: string; privateKey: string };
}

export interface PushOutcome {
  ok: boolean;
  /** L'abonnement n'existe plus : à retirer. */
  gone?: boolean;
  error?: string;
}

export type PushSender = (subscription: PushSubscriptionInput, payload: string, options: PushOptions) => Promise<PushOutcome>;

export const sendWebPush: PushSender = async (subscription, payload, options) => {
  try {
    await webpush.sendNotification(subscription, payload, {
      vapidDetails: options.vapid,
      TTL: options.ttl,
      urgency: options.urgency,
      timeout: 10_000,
      ...(options.topic ? { topic: options.topic } : {}),
    });
    return { ok: true };
  } catch (err) {
    const status = (err as { statusCode?: number }).statusCode;
    return { ok: false, gone: status === 404 || status === 410, error: status ? `Le service push a répondu ${status}.` : errorMessage(err) };
  }
};

export function generateVapidKeys(): { publicKey: string; privateKey: string } {
  return webpush.generateVAPIDKeys();
}
