/** Serveurs IMAP et SMTP locaux (démonstration et tests), en mémoire, sur 127.0.0.1. */
import type { AddressInfo, Socket } from 'node:net';
import hoodiecrow, { type HoodiecrowServer, type StoredMailbox } from 'hoodiecrow-imap';
import fetchHandlers from 'hoodiecrow-imap/lib/commands/handlers/fetch.js';
import { SMTPServer } from 'smtp-server';

// Défaut de hoodiecrow : une lecture partielle (« BODY[1]<0.4096> ») abîme la demande dès le premier message,
// et les suivants reviennent vides. On rétablit la demande d'origine pour chaque message.
const readBody = fetchHandlers.BODY;
if (readBody) {
  fetchHandlers.BODY = (connection, message, query) => {
    if (query.partial) {
      query.fullPartial ??= [...query.partial];
      query.partial = [...query.fullPartial];
    }
    const out = readBody(connection, message, query);
    if (query.fullPartial) query.partial = query.fullPartial.slice(0, 1);
    return out;
  };
}

export interface FakeMessage {
  raw: string;
  flags?: string[];
  date: Date;
}

export interface FakeImapOptions {
  user: string;
  password: string;
  /** Contenu par dossier : `inbox`, `sent`, `drafts`, `archive`, `trash`, `spam`. */
  folders?: Partial<Record<FakeFolder, FakeMessage[]>>;
  /** Extensions IMAP annoncées ; par défaut toutes celles d'un serveur moderne. */
  plugins?: string[];
  specialUse?: boolean;
  /** Arborescence à la Gmail : `[Gmail]/…`, « Tous les messages » en guise d'archive. */
  gmail?: boolean;
}

export type FakeFolder = 'inbox' | 'sent' | 'drafts' | 'archive' | 'trash' | 'spam';

export const FULL_PLUGINS = ['ID', 'IDLE', 'UIDPLUS', 'MOVE', 'SPECIAL-USE', 'CONDSTORE', 'ENABLE', 'NAMESPACE', 'UNSELECT', 'LITERALPLUS'];

/** Noms en UTF-7 modifié, comme sur un vrai serveur. */
const PATHS: Record<FakeFolder, { path: string; use: string }> = {
  inbox: { path: 'INBOX', use: '' },
  sent: { path: 'Envoy&AOk-s', use: '\\Sent' },
  drafts: { path: 'Brouillons', use: '\\Drafts' },
  archive: { path: 'Archives', use: '\\Archive' },
  trash: { path: 'Corbeille', use: '\\Trash' },
  spam: { path: 'Ind&AOk-sirables', use: '\\Junk' },
};

const GMAIL_PATHS: Record<FakeFolder, { path: string; use: string }> = {
  inbox: { path: 'INBOX', use: '' },
  sent: { path: '[Gmail]/Messages envoy&AOk-s', use: '\\Sent' },
  drafts: { path: '[Gmail]/Brouillons', use: '\\Drafts' },
  archive: { path: '[Gmail]/Tous les messages', use: '\\All' },
  trash: { path: '[Gmail]/Corbeille', use: '\\Trash' },
  spam: { path: '[Gmail]/Spam', use: '\\Junk' },
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function imapDate(d: Date): string {
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${p(d.getUTCDate())}-${MONTHS[d.getUTCMonth()]}-${d.getUTCFullYear()} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())} +0000`;
}

export class FakeImap {
  private readonly sockets = new Set<Socket>();
  /** Lignes de commande reçues, sans leur étiquette (« UID STORE 3 +FLAGS … ») : pour vérifier ce que Courrier demande. */
  readonly commands: string[] = [];

  private constructor(
    private readonly server: HoodiecrowServer,
    readonly port: number,
    private readonly paths: typeof PATHS,
  ) {
    server.server.on('connection', (socket: Socket) => {
      this.sockets.add(socket);
      socket.on('data', (data: Buffer) => {
        for (const line of data.toString('latin1').split('\r\n')) {
          const command = /^[A-Z0-9]+ ([A-Z].*)$/i.exec(line)?.[1];
          if (command && !/^LOGIN|^AUTHENTICATE/i.test(command)) this.commands.push(command);
        }
        if (this.commands.length > 5000) this.commands.splice(0, 1000);
      });
      socket.on('close', () => this.sockets.delete(socket));
    });
  }

  static async start(options: FakeImapOptions): Promise<FakeImap> {
    const list = (f: FakeFolder) => (options.folders?.[f] ?? []).map((m) => ({ raw: m.raw, flags: [...(m.flags ?? [])], internaldate: imapDate(m.date) }));
    const paths = options.gmail ? GMAIL_PATHS : PATHS;
    const others = (Object.keys(PATHS) as FakeFolder[]).filter((f) => f !== 'inbox');
    const server = hoodiecrow({
      plugins: options.plugins ?? FULL_PLUGINS,
      users: { [options.user]: { password: options.password } },
      storage: {
        INBOX: { messages: list('inbox') },
        '': {
          separator: '/',
          folders: options.gmail
            ? {
                '[Gmail]': {
                  flags: ['\\Noselect'],
                  folders: Object.fromEntries(others.map((f) => [paths[f].path.slice('[Gmail]/'.length), { messages: list(f), 'special-use': paths[f].use }])),
                },
              }
            : Object.fromEntries(others.map((f) => [paths[f].path, { messages: list(f), ...(options.specialUse === false ? {} : { 'special-use': paths[f].use }) }])),
        },
      },
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    return new FakeImap(server, (server.server.address() as AddressInfo).port, paths);
  }

  mailbox(folder: FakeFolder): StoredMailbox {
    const box = this.server.getMailbox(this.paths[folder].path);
    if (!box) throw new Error(`Dossier absent : ${folder}`);
    return box;
  }

  /** Dépose un message, annoncé aux connexions en IDLE. */
  deliver(raw: string, flags: string[] = [], folder: FakeFolder = 'inbox', date: Date = new Date()): void {
    this.server.appendMessage(this.paths[folder].path, flags, imapDate(date), raw);
  }

  find(folder: FakeFolder, text: string) {
    return this.mailbox(folder).messages.find((m) => m.raw.includes(text));
  }

  /** Retire un message sans l'annoncer, comme si un autre logiciel l'avait supprimé entre deux synchros. */
  removeSilently(folder: FakeFolder, text: string): void {
    const box = this.mailbox(folder);
    box.messages = box.messages.filter((m) => !m.raw.includes(text));
  }

  /** Remplace une commande IMAP par un refus ; renvoie la fonction qui rétablit. */
  refuse(command: string): () => void {
    const original = this.server.getCommandHandler(command);
    this.server.setCommandHandler(command, (connection, parsed, data, callback) => {
      connection.send({ tag: parsed.tag, command: 'NO', attributes: [{ type: 'TEXT', value: 'Refus de test' }] }, 'REFUS', parsed, data);
      callback();
    });
    return () => this.server.setCommandHandler(command, original);
  }

  /** Remplace le traitement d'une commande ; `next` appelle le traitement d'origine. Renvoie la fonction qui rétablit. */
  intercept(command: string, handler: (args: { connection: any; parsed: any; data: any; callback: () => void }, next: () => void) => void): () => void {
    const original = this.server.getCommandHandler(command);
    this.server.setCommandHandler(command, (connection, parsed, data, callback) => {
      handler({ connection, parsed, data, callback }, () => original(connection, parsed, data, callback));
    });
    return () => this.server.setCommandHandler(command, original);
  }

  dropConnections(): void {
    for (const socket of [...this.sockets]) socket.destroy();
  }

  async stop(): Promise<void> {
    this.dropConnections();
    await new Promise<void>((resolve) => {
      this.server.server.close(() => resolve());
      setTimeout(resolve, 500).unref();
    });
  }
}

export interface ReceivedMail {
  from: string;
  to: string[];
  raw: string;
}

export class FakeSmtp {
  readonly received: ReceivedMail[] = [];
  /** Réponse d'erreur à la réception du message, si définie. */
  rejectWith: string | null = null;
  /** Adresses refusées une à une (RCPT TO). */
  readonly refusedRecipients = new Set<string>();
  /** Reçoit le message, puis coupe sans répondre : l'expéditeur ne peut pas savoir s'il est parti. */
  hangUpAfterData = false;
  onMail: ((mail: ReceivedMail) => void) | null = null;
  private server!: SMTPServer;
  port = 0;

  static async start(options: { user: string; password: string }): Promise<FakeSmtp> {
    const self = new FakeSmtp();
    self.server = new SMTPServer({
      authOptional: false,
      allowInsecureAuth: true,
      disabledCommands: ['STARTTLS'],
      onAuth: (auth, _session, cb) =>
        auth.username === options.user && auth.password === options.password ? cb(null, { user: auth.username }) : cb(new Error('Identifiants refusés')),
      onRcptTo: (address, _session, cb) => (self.refusedRecipients.has(address.address) ? cb(Object.assign(new Error('Boîte inconnue'), { responseCode: 550 })) : cb()),
      onData: (stream, session, cb) => {
        const chunks: Buffer[] = [];
        stream.on('data', (c: Buffer) => chunks.push(c));
        stream.on('end', () => {
          if (self.rejectWith) return cb(Object.assign(new Error(self.rejectWith), { responseCode: 550 }));
          const mail: ReceivedMail = {
            from: session.envelope.mailFrom ? session.envelope.mailFrom.address : '',
            to: session.envelope.rcptTo.map((r) => r.address),
            raw: Buffer.concat(chunks).toString('binary'),
          };
          self.received.push(mail);
          if (self.hangUpAfterData) return self.dropConnections();
          cb(null, 'Accepté');
          self.onMail?.(mail);
        });
      },
    });
    self.server.on('error', () => {});
    await new Promise<void>((resolve) => self.server.listen(0, '127.0.0.1', resolve));
    self.port = (self.server.server.address() as AddressInfo).port;
    return self;
  }

  dropConnections(): void {
    for (const c of (this.server as unknown as { connections: Set<{ _socket: Socket }> }).connections) c._socket.destroy();
  }

  stop(): Promise<void> {
    return new Promise((resolve) => this.server.close(() => resolve()));
  }
}
