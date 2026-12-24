declare module 'hoodiecrow-imap' {
  import type { Server } from 'node:net';
  export interface StoredMessage {
    raw: string;
    flags: string[];
    uid: number;
    internaldate?: string | Date;
  }
  export interface StoredMailbox {
    path: string;
    messages: StoredMessage[];
    uidvalidity: number;
    uidnext: number;
  }
  export type CommandHandler = (connection: any, parsed: any, data: any, callback: () => void) => void;
  export interface HoodiecrowServer {
    server: Server;
    listen(port: number, host: string, cb: () => void): void;
    close(cb?: () => void): void;
    getMailbox(path: string): StoredMailbox | undefined;
    appendMessage(mailbox: string, flags: string[], internaldate: string | Date | false, raw: string): void;
    setCommandHandler(command: string, handler: CommandHandler): void;
    getCommandHandler(command: string): CommandHandler;
    notify(command: unknown, mailbox: StoredMailbox): void;
  }
  export default function hoodiecrow(options: Record<string, unknown>): HoodiecrowServer;
}

declare module 'hoodiecrow-imap/lib/commands/handlers/fetch.js' {
  type FetchQuery = { partial?: number[]; fullPartial?: number[] };
  const handlers: Record<string, (connection: unknown, message: unknown, query: FetchQuery) => unknown>;
  export default handlers;
}
