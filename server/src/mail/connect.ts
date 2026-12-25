/** Connexions IMAP et SMTP : création, vérification, classement des erreurs. */
import { ImapFlow } from 'imapflow';
import nodemailer from 'nodemailer';
import type { ConnectionCheck, ConnectionErrorCode, ConnectionTestResult, ServerEndpoint } from '@courrier/shared';
import { errorMessage, withTimeout } from '../util';

export interface Credentials {
  username: string;
  password: string;
}

const TLS_CODES = new Set([
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'EPROTO',
  'ETLS',
  'ERR_SSL_WRONG_VERSION_NUMBER',
]);
const TIMEOUT_CODES = new Set(['ETIMEDOUT', 'CONNECT_TIMEOUT', 'GREETING_TIMEOUT', 'UPGRADE_TIMEOUT', 'ESOCKETTIMEDOUT']);
const NETWORK_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EPIPE',
  'EDNS',
  'ECONNECTION',
  'NoConnection',
  'EConnectionClosed',
  'ClosedAfterConnectTLS',
  'ClosedAfterConnectText',
]);

interface MailError {
  code?: string;
  message?: string;
  authenticationFailed?: boolean;
  tlsFailed?: boolean;
  responseCode?: number;
  responseText?: string;
  response?: unknown;
  cause?: unknown;
}

export interface ClassifiedError {
  code: ConnectionErrorCode;
  /** Message en français, montrable à l'utilisateur. */
  message: string;
}

/** Classe une erreur ImapFlow ou Nodemailer et la formule en français. */
export function classifyError(err: unknown, endpoint?: ServerEndpoint): ClassifiedError {
  const e = (err ?? {}) as MailError;
  const where = endpoint ? ` (${endpoint.host}:${endpoint.port})` : '';
  const codes = [e.code, (e.cause as MailError | undefined)?.code].filter((c): c is string => typeof c === 'string');
  const text = errorMessage(err);
  if (e.authenticationFailed || codes.includes('EAUTH') || e.responseCode === 535 || e.responseCode === 534) {
    const detail = typeof e.responseText === 'string' && e.responseText.trim() ? ` Réponse du serveur : « ${e.responseText.trim().slice(0, 200)} ».` : '';
    return {
      code: 'auth',
      message: `Identifiant ou mot de passe refusé.${detail} Certains fournisseurs exigent un mot de passe d'application.`,
    };
  }
  if (codes.some((c) => TLS_CODES.has(c) || c.startsWith('ERR_TLS') || c.startsWith('ERR_SSL')) || e.tlsFailed || /self.signed|certificate|wrong version number|STARTTLS/i.test(text)) {
    const self = /self.signed/i.test(text) || codes.some((c) => c.includes('SELF_SIGNED'));
    return {
      code: 'tls',
      message: self
        ? `Le serveur${where} présente un certificat auto-signé. S'il s'agit de votre serveur personnel, acceptez le certificat non reconnu.`
        : `Liaison chiffrée impossible${where} : vérifiez le port et le type de sécurité (TLS ou STARTTLS), ou le certificat du serveur.`,
    };
  }
  if (codes.some((c) => TIMEOUT_CODES.has(c)) || /timed? ?out/i.test(text)) {
    return { code: 'timeout', message: `Le serveur ne répond pas${where} : vérifiez l'adresse et le port.` };
  }
  if (codes.includes('ENOTFOUND') || codes.includes('EDNS') || codes.includes('EAI_AGAIN')) {
    return { code: 'network', message: `Serveur introuvable${where} : vérifiez son nom.` };
  }
  if (codes.some((c) => NETWORK_CODES.has(c)) || codes.includes('ESOCKET') || /connection|socket/i.test(text)) {
    return { code: 'network', message: `Connexion impossible au serveur${where}.` };
  }
  return { code: 'unknown', message: `Erreur du serveur de courrier${where} : ${text.slice(0, 200)}` };
}

export interface ImapOptions {
  timeoutMs?: number;
  /** Redémarre l'IDLE périodiquement (les serveurs coupent au bout de 30 min, parfois moins). */
  maxIdleTimeMs?: number;
}

/** Client ImapFlow prêt à connecter. Les journaux d'ImapFlow sont coupés : ils contiennent le courrier. */
export function createImapClient(endpoint: ServerEndpoint, cred: Credentials, opts: ImapOptions = {}): ImapFlow {
  const timeout = opts.timeoutMs ?? 20_000;
  const client = new ImapFlow({
    host: endpoint.host,
    port: endpoint.port,
    secure: endpoint.security === 'tls',
    ...(endpoint.security === 'starttls' ? { doSTARTTLS: true } : endpoint.security === 'none' ? { doSTARTTLS: false } : {}),
    auth: { user: cred.username, pass: cred.password },
    tls: { rejectUnauthorized: !endpoint.allowInvalidCert },
    logger: false,
    clientInfo: { name: 'Courrier', version: '0.1.0' },
    disableAutoIdle: true,
    maxIdleTime: opts.maxIdleTimeMs ?? 9 * 60_000,
    connectionTimeout: timeout,
    greetingTimeout: timeout,
    socketTimeout: 12 * 60_000,
  });
  // Sans écouteur, une erreur de socket tuerait le processus.
  client.on('error', () => {});
  return client;
}

export async function closeImap(client: ImapFlow | null | undefined): Promise<void> {
  if (!client) return;
  try {
    if (client.usable) await withTimeout(client.logout(), 1500);
  } catch {
    // Fermeture brutale ci-dessous.
  }
  try {
    client.close();
  } catch {
    // Déjà fermé.
  }
}

export function createSmtpTransport(endpoint: ServerEndpoint, cred: Credentials, timeoutMs = 20_000) {
  return nodemailer.createTransport({
    host: endpoint.host,
    port: endpoint.port,
    secure: endpoint.security === 'tls',
    requireTLS: endpoint.security === 'starttls',
    ignoreTLS: endpoint.security === 'none',
    ...(cred.username ? { auth: { user: cred.username, pass: cred.password } } : {}),
    tls: { rejectUnauthorized: !endpoint.allowInvalidCert },
    connectionTimeout: timeoutMs,
    greetingTimeout: timeoutMs,
    // Un serveur qui analyse les pièces jointes peut tarder à répondre après avoir tout reçu (RFC 5321 : 10 min).
    // Renoncer plus tôt ferait croire à un échec, et envoyer deux fois.
    socketTimeout: 10 * 60_000,
    disableFileAccess: true,
    disableUrlAccess: true,
  });
}

async function checkImap(endpoint: ServerEndpoint, cred: Credentials, timeoutMs: number): Promise<ConnectionCheck> {
  const client = createImapClient(endpoint, cred, { timeoutMs });
  try {
    await withTimeout(client.connect(), timeoutMs);
    return { ok: true };
  } catch (err) {
    const c = classifyError(err, endpoint);
    return { ok: false, code: c.code, error: c.message };
  } finally {
    await closeImap(client);
  }
}

async function checkSmtp(endpoint: ServerEndpoint, cred: Credentials, timeoutMs: number): Promise<ConnectionCheck> {
  const transport = createSmtpTransport(endpoint, cred, timeoutMs);
  try {
    await withTimeout(transport.verify(), timeoutMs);
    return { ok: true };
  } catch (err) {
    const c = classifyError(err, endpoint);
    return { ok: false, code: c.code, error: c.message };
  } finally {
    transport.close();
  }
}

/** Vérifie IMAP et SMTP en parallèle, sans rien enregistrer. */
export async function testConnection(
  imap: ServerEndpoint,
  smtp: ServerEndpoint,
  cred: Credentials,
  timeoutMs = 20_000,
): Promise<ConnectionTestResult> {
  const [i, s] = await Promise.all([checkImap(imap, cred, timeoutMs), checkSmtp(smtp, cred, timeoutMs)]);
  return { imap: i, smtp: s };
}
