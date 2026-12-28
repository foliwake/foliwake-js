// Who may talk to the page of `foliwake asset review`: only the browser that was opened from the terminal.
//
// The address in the terminal has a code that works once. The browser exchanges it at once for a cookie that no script
// can read, and every other request needs that cookie. So what a launcher, a history or a log keeps opens nothing.
// The server is on 127.0.0.1 alone; Host, Origin and Sec-Fetch-Site keep out other pages of the same browser.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';

export const START_PATH = '/start';

export interface Denied {
  status: 403 | 405 | 415 | 421;
  why: string;
}

const secret = (): string => randomBytes(32).toString('base64url');

const digest = (text: string): Buffer => createHash('sha256').update(text).digest();
const isSame = (a: string, b: string): boolean => timingSafeEqual(digest(a), digest(b));

function cookieIn(header: string | undefined, name: string): string | null {
  const pairs = (header ?? '').split(';').map((pair) => pair.trim());
  const own = pairs.find((pair) => pair.startsWith(`${name}=`));
  return own === undefined ? null : own.slice(name.length + 1);
}

export class Access {
  private readonly token = secret();
  private code: string | null = null;
  readonly origin: string;
  private readonly host: string;
  /** A browser sends a cookie to every port of a host, so the name says which one it is for. */
  private readonly cookie: string;

  constructor(port: number) {
    this.host = `127.0.0.1:${port}`;
    this.origin = `http://${this.host}`;
    this.cookie = `foliwake-review-${port}`;
  }

  /** Whether an address was given out that nobody used yet. */
  get isAwaited(): boolean {
    return this.code !== null;
  }

  /** An address that opens the review once. An earlier one that was not used stops working. */
  newAddress(): string {
    this.code = secret();
    return `${this.origin}${START_PATH}?code=${this.code}`;
  }

  /** The `Set-Cookie` for the code, which is used up; null: it is not the one that was given out. */
  exchange(code: string | null): string | null {
    if (this.code === null || code === null || !isSame(this.code, code)) return null;
    this.code = null;
    return `${this.cookie}=${this.token}; HttpOnly; SameSite=Strict; Path=/`;
  }

  /** Another name for this computer is refused: a page of the web could have made it point here. */
  hostProblem({ host }: IncomingHttpHeaders): Denied | null {
    return host === this.host ? null : { status: 421, why: `This review is only at ${this.origin}.` };
  }

  /** What keeps a request from the review; null: it is from its page. */
  problem(method: string, headers: IncomingHttpHeaders): Denied | null {
    const site = headers['sec-fetch-site'];
    if (site !== undefined && site !== 'same-origin' && site !== 'none') {
      return { status: 403, why: 'Another page asked for this.' };
    }
    const cookie = cookieIn(headers.cookie, this.cookie);
    if (cookie === null || !isSame(cookie, this.token)) return { status: 403, why: 'This browser was not let in.' };
    return method === 'POST' ? this.changeProblem(headers) : null;
  }

  private changeProblem({ origin, 'content-type': type }: IncomingHttpHeaders): Denied | null {
    if (origin !== this.origin) return { status: 403, why: 'A change has to come from the page itself.' };
    return type === 'application/json' ? null : { status: 415, why: 'A change is sent as JSON.' };
  }
}
