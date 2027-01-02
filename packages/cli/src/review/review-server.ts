// The page of `foliwake asset review` on this computer: its files, the pictures, and what the person decides. It asks
// only this process, and nothing here sends a picture anywhere.
import { readFileSync } from 'node:fs';
import { type IncomingMessage, type Server, type ServerResponse, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { pictureHeaders } from '../lib/svg-headers.js';
import { isObject } from '../media/field-checks.js';
import { Access, type Denied, START_PATH } from './access.js';
import { OtherPicture, type SideFile, pictureTypeOf } from './picture-bytes.js';
import { Presence, type PresenceTimes } from './presence.js';
import { ReviewRefusal } from './refusal.js';
import { Room } from './room.js';
import type { Choosing, Decision, ReviewSession, Side } from './session.js';
import { wordsOf } from './words.js';

/** The page is shipped as it is written (dist/review/ → ../../review-page). */
const PAGE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../review-page');

const TYPES = { html: 'text/html', css: 'text/css', js: 'text/javascript' } as const;
/** The only files that are sent, by their address. */
export const PAGE_FILES: Readonly<Record<string, string>> = {
  '/': 'index.html',
  '/review.css': 'review.css',
  '/review.js': 'review.js',
  '/connection.js': 'connection.js',
  '/dom.js': 'dom.js',
  '/finish.js': 'finish.js',
  '/look.js': 'look.js',
  '/overview.js': 'overview.js',
  '/sight.js': 'sight.js',
  '/texts.js': 'texts.js',
  '/top.js': 'top.js',
  '/viewers.js': 'viewers.js',
  '/words.js': 'words.js',
};

const POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self'",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

const HEADERS = {
  'Cache-Control': 'no-store',
  'Content-Security-Policy': POLICY,
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Referrer-Policy': 'same-origin',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
};

const BODY_MAX_BYTES = 256 * 1024;
const WATCH_MS = 1_500;
/** A line now and then, so that a page that is gone without a word is noticed. */
const ALIVE_MS = 20_000;

/** What the command shows around the cards. */
export interface ReviewAbout {
  site: string;
  server: string;
  /** The folder the printed command runs in. */
  runsIn: string;
  drafts: string;
  out: string;
}

export type ReviewEnd = 'written' | 'closed' | 'never-opened' | 'interrupted';

export interface ReviewServerOptions {
  session: ReviewSession;
  about: ReviewAbout;
  /** A side of the card that has the seal; throws OtherPicture when there is none. */
  sideOf: (seal: string, side: Side) => SideFile;
  /** 0: any free one. */
  port: number;
  times: PresenceTimes;
  /** A browser that was not let in asked for the page: `address` opens it, once. */
  onStranger: (address: string) => void;
}

type Body = Record<string, unknown>;
/** `seen`: the revision of the state that the page had. */
type ChangeOf = (seen: number, body: Body) => Promise<object | void>;

/** Browsers ask for it by themselves; there is none. */
const ICON_PATH = '/favicon.ico';

const FILE = /^\/files\/([0-9a-f]{64})\/(draft|current)$/;

function send(res: ServerResponse, status: number, type: string, body: string | Buffer, more = {}): void {
  const bytes = typeof body === 'string' ? Buffer.from(body) : body;
  res.writeHead(status, { ...HEADERS, 'Content-Type': type, 'Content-Length': bytes.length, ...more });
  res.end(bytes);
}

const sendText = (res: ServerResponse, status: number, text: string): void =>
  send(res, status, 'text/plain; charset=utf-8', `${text}\n`);

const sendJson = (res: ServerResponse, status: number, value: unknown): void =>
  send(res, status, 'application/json', JSON.stringify(value));

/**
 * The answer to the code. It leads on by itself, as a page of its own and not as a redirect: a browser that came from
 * another site would not send the new cookie along with a redirect.
 */
const LET_IN =
  '<!doctype html><html lang="en"><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=/">' +
  '<title>Foliwake review</title><p><a href="/">Open the review</a></p></html>';

/** The page has the answer, or is gone. */
const gone = (res: ServerResponse): Promise<void> =>
  new Promise((resolve) => (res.destroyed ? resolve() : res.once('close', () => resolve())));

async function bodyOf(req: IncomingMessage): Promise<Body> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > BODY_MAX_BYTES) throw new ReviewRefusal('invalid', 'That is too much text.');
    chunks.push(chunk);
  }
  const value = parsed(Buffer.concat(chunks).toString('utf8'));
  if (!isObject(value)) throw new ReviewRefusal('invalid', 'That is no request of this page.');
  return value;
}

function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

const isDecision = (value: unknown): value is Decision | null =>
  value === null || value === 'chosen' || value === 'left';

function choosingOf({ seal, decision, shown, severalPages }: Body): Choosing {
  if (typeof seal !== 'string' || !isDecision(decision) || !Array.isArray(shown)) {
    throw new ReviewRefusal('invalid', 'That is no decision of this page.');
  }
  return { seal, decision, shown: shown as Side[], severalPages: severalPages === true };
}

export class ReviewServer {
  /** How the review ended. */
  readonly ended: Promise<ReviewEnd>;
  private end: (how: ReviewEnd) => void = () => undefined;
  private readonly http: Server;
  private readonly presence: Presence;
  private readonly streams = new Set<ServerResponse>();
  private readonly timers: NodeJS.Timeout[] = [];
  private readonly room = new Room();
  private isWatching = false;
  private access!: Access;

  private constructor(private readonly options: ReviewServerOptions) {
    this.ended = new Promise((resolve) => (this.end = resolve));
    this.presence = new Presence(options.times, (why) => this.end(why));
    this.http = createServer((req, res) => void this.answer(req, res));
  }

  /** Listens on this computer alone. */
  static async start(options: ReviewServerOptions): Promise<ReviewServer> {
    const server = new ReviewServer(options);
    await server.listen(options.port);
    return server;
  }

  newAddress(): string {
    return this.access.newAddress();
  }

  interrupt(): void {
    this.end('interrupted');
  }

  /** Ends every connection. The page keeps what it shows. */
  async close(): Promise<void> {
    this.presence.stop();
    for (const timer of this.timers) clearInterval(timer);
    for (const stream of this.streams) stream.end('event: over\ndata: {}\n\n');
    const closed = new Promise<void>((resolve) => this.http.close(() => resolve()));
    this.http.closeIdleConnections();
    const force = setTimeout(() => this.http.closeAllConnections(), 1_000);
    await closed;
    clearTimeout(force);
  }

  private async listen(port: number): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.http.once('error', reject);
      this.http.listen(port, '127.0.0.1', resolve);
    });
    this.access = new Access((this.http.address() as AddressInfo).port);
    this.presence.start();
    this.options.session.onChange(() => this.heard());
    this.timers.push(setInterval(() => void this.watch(), WATCH_MS));
    this.timers.push(setInterval(() => this.keepAlive(), ALIVE_MS));
  }

  private async watch(): Promise<void> {
    if (this.streams.size === 0 || this.isWatching) return;
    this.isWatching = true;
    await this.options.session.watch().catch(() => undefined); // the next one looks again
    this.isWatching = false;
  }

  private keepAlive(): void {
    for (const stream of this.streams) stream.write(': here\n\n');
  }

  private async answer(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      await this.route(req, res);
    } catch (error) {
      if (res.headersSent) return void res.destroy();
      if (error instanceof ReviewRefusal) return this.refuse(res, error);
      if (error instanceof OtherPicture) return sendText(res, 409, error.message);
      sendText(res, 500, 'It did not work. The terminal may say more.');
    }
  }

  private refuse(res: ServerResponse, { code, message }: ReviewRefusal): void {
    const status = code === 'invalid' ? 400 : 409;
    sendJson(res, status, { refused: { code, message }, state: this.options.session.state() });
  }

  private async route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const { method = '', headers } = req;
    const wrongHost = this.access.hostProblem(headers);
    if (wrongHost !== null) return this.deny(res, wrongHost);
    if (method !== 'GET' && method !== 'POST') return this.deny(res, { status: 405, why: 'GET and POST only.' });
    const { pathname, searchParams } = new URL(req.url ?? '/', this.access.origin);
    if (pathname === START_PATH && method === 'GET') return this.letIn(res, searchParams.get('code'));
    if (pathname === ICON_PATH) return void res.writeHead(204, HEADERS).end();
    const problem = this.access.problem(method, headers);
    if (problem !== null) return pathname === '/' ? this.denyPage(res, problem) : this.deny(res, problem);
    if (method === 'POST') return this.change(pathname, await bodyOf(req), res);
    return this.read(pathname, req, res);
  }

  private deny(res: ServerResponse, { status, why }: Denied): void {
    sendText(res, status, why);
  }

  /** A person opened the page itself, in another browser perhaps. The terminal then has a new address for them. */
  private denyPage(res: ServerResponse, { status }: Denied): void {
    this.offerAddress();
    sendText(res, status, 'This review opens with the address that the terminal shows. It works once.');
  }

  private offerAddress(): void {
    if (!this.access.isAwaited) this.options.onStranger(this.newAddress());
  }

  private letIn(res: ServerResponse, code: string | null): void {
    const cookie = this.access.exchange(code);
    if (cookie !== null) return send(res, 200, 'text/html; charset=utf-8', LET_IN, { 'Set-Cookie': cookie });
    this.offerAddress();
    sendText(res, 403, 'This address was used already. The terminal shows a new one.');
  }

  private async read(pathname: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (Object.hasOwn(PAGE_FILES, pathname)) return this.sendPageFile(res, PAGE_FILES[pathname]!);
    if (pathname === '/events') return this.stream(req, res);
    const file = FILE.exec(pathname);
    if (file === null) return sendText(res, 404, 'There is nothing here.');
    return this.sendSide(res, file[1]!, file[2] as Side);
  }

  private sendPageFile(res: ServerResponse, name: string): void {
    const type = TYPES[path.extname(name).slice(1) as keyof typeof TYPES];
    send(res, 200, `${type}; charset=utf-8`, readFileSync(path.join(PAGE_DIR, name)));
  }

  private async sendSide(res: ServerResponse, seal: string, side: Side): Promise<void> {
    const file = this.options.sideOf(seal, side);
    await this.room.use(file.bytes, async () => {
      if (res.destroyed) return; // the page went on meanwhile
      const bytes = await file.read();
      this.sendPicture(res, { seal, side }, bytes, pictureTypeOf(bytes, file.ext));
      await gone(res); // until then the bytes are in memory
    });
  }

  private sendPicture(
    res: ServerResponse,
    { seal, side }: { seal: string; side: Side },
    bytes: Buffer,
    type: string | null,
  ): void {
    if (type === null) return sendText(res, 415, 'This is no picture that a page can show.');
    // Before the last byte, so that the page can never be ahead of this process.
    this.options.session.handOut(seal, side);
    // No server has checked a draft yet: a browser runs and loads nothing of an SVG, also when it is opened by itself.
    send(res, 200, type, bytes, pictureHeaders(type));
  }

  /** The page holds this connection as long as it is open. It hears of every change here. */
  private stream(req: IncomingMessage, res: ServerResponse): void {
    res.writeHead(200, { ...HEADERS, 'Content-Type': 'text/event-stream' });
    this.streams.add(res);
    this.presence.came();
    req.on('close', () => {
      this.streams.delete(res);
      this.presence.left();
    });
    res.write(`event: about\ndata: ${JSON.stringify(this.options.about)}\n\n`);
    this.tell(res);
  }

  private tell(res: ServerResponse): void {
    res.write(`event: state\ndata: ${JSON.stringify(this.options.session.state())}\n\n`);
  }

  /** The session has another state. That the list is written ends the review, whoever is still there to hear it. */
  private heard(): void {
    for (const stream of this.streams) this.tell(stream);
    if (this.options.session.result !== null) this.end('written');
  }

  private async change(pathname: string, body: Body, res: ServerResponse): Promise<void> {
    const { session } = this.options;
    const work = Object.hasOwn(this.changes, pathname) ? this.changes[pathname] : undefined;
    if (work === undefined) return sendText(res, 404, 'There is nothing here.');
    const answer = await work(Number(body.revision), body);
    sendJson(res, 200, { ...answer, state: session.state() });
  }

  /** What the page can do, by address. Each may answer something besides the new state. */
  private readonly changes: Readonly<Record<string, ChangeOf | undefined>> = {
    '/api/decide': async (seen, body) => this.options.session.decide(seen, choosingOf(body)),
    '/api/undo': async (seen) => ({ seal: await this.options.session.undo(seen) }),
    '/api/words': async (seen, { seal, words }) => this.options.session.setWords(seen, String(seal), wordsOf(words)),
    '/api/look': () => this.options.session.lookAgain(),
    '/api/check': (seen) => this.options.session.propose(seen),
    '/api/write': async (seen, { proposal, allPages }) => {
      await this.options.session.write(seen, { proposal: String(proposal), allPages: allPages === true });
    },
  };
}
