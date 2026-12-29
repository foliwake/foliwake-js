// A core caller that calls a server: `core.sites.status(input)` becomes the tRPC query `sites.status` on
// `<server>/api/rpc`, with the sign-in token. Which procedures exist and which are queries comes from the
// contract (`@foliwake/core-contract`); a server's `CoreError` arrives as a `CoreFailure`. Each request names its
// server to the update notices of a running `foliwake` (update/notices.ts) as it is sent, through the fetch it is
// sent with; outside a `foliwake` command line that does nothing.
import { PROCEDURES, type CoreCaller } from '@foliwake/core-contract';

import { notingFetch } from '../update/notices.js';
import { clientName } from '../version.js';
import { type CoreError, CoreFailure } from './core-failure.js';
import { contradictionIn } from './media-contradictions.js';
import { wrongMediaField } from './media-answers.js';
import { RpcError, RpcTransportError, rpcCall } from './rpc-wire.js';

export const RPC_PATH = '/api/rpc';

/** The header the caller names its client in; servers log it. */
export const CLI_HEADER = 'X-Foliwake-Cli';

function unreachable(origin: string, cause: unknown): CoreFailure {
  const message = `The server ${origin} cannot be reached or did not answer as a Foliwake server.`;
  return new CoreFailure({ code: 'SERVER_UNREACHABLE', category: 'unavailable', retryable: true, message }, cause);
}

const isText = (value: unknown): boolean => typeof value === 'string';

const isField = (value: unknown): boolean => {
  const { path, message } = (value ?? {}) as Partial<Record<'path' | 'message', unknown>>;
  return (path === undefined || isText(path)) && isText(message);
};

/** Whether all that is printed of the error is there and of its kind. */
function isCoreError(value: unknown): value is CoreError {
  const { code, message, category, fields } = (value ?? {}) as Partial<Record<keyof CoreError, unknown>>;
  const isListed = fields === undefined || (Array.isArray(fields) && fields.every(isField));
  return isText(code) && isText(message) && isText(category) && isListed;
}

function failureOf(error: unknown, origin: string): CoreFailure {
  if (error instanceof RpcTransportError) return unreachable(origin, error);
  if (error instanceof RpcError) {
    const coreError = error.data?.coreError;
    if (isCoreError(coreError)) return new CoreFailure(coreError, error);
    if (error.data == null) return unreachable(origin, error);
  }
  const message = `The server ${origin} answered unexpectedly.`;
  return new CoreFailure({ code: 'SERVER_FAILED', category: 'internal', retryable: false, message }, error);
}

/**
 * The answer, when all it says of files of the media catalog can be used (media-answers.ts). Any other is a failure of
 * the server under way: a change it answers so may be saved.
 */
function checkedMedia(procedure: string, answer: unknown, origin: string): unknown {
  const field = wrongMediaField(procedure, answer);
  const contradiction = field === null ? contradictionIn(procedure, answer) : null;
  if (field === null && contradiction === null) return answer;
  const what =
    field === null
      ? `about the media catalog without a usable "${contradiction}"`
      : `with an item of the media catalog that has no usable "${field}"`;
  const message = `The server ${origin} answered ${what}.`;
  throw new CoreFailure({ code: 'SERVER_ANSWER_INVALID', category: 'internal', retryable: false, message });
}

export interface RemoteCallerOptions {
  origin: string;
  token: string | null;
  /** The procedures this client knows, with their kind (default: the contract's). */
  manifest?: Readonly<Record<string, 'query' | 'mutation'>>;
  /** Sent as X-Foliwake-Cli (default: this package's name and version). */
  client?: string;
  fetch?: typeof fetch;
}

function headersOf(token: string | null, client: string): Record<string, string> {
  return { [CLI_HEADER]: client, ...(token ? { authorization: `Bearer ${token}` } : {}) };
}

export function createRemoteCaller(options: RemoteCallerOptions): CoreCaller {
  const { origin, token, manifest = PROCEDURES, client = clientName(), fetch: fetchImpl = fetch } = options;
  const headers = headersOf(token, client);
  const sending = notingFetch(origin, fetchImpl);

  const call = async (path: string, input: unknown) => {
    const type = Object.hasOwn(manifest, path) ? manifest[path] : undefined;
    if (type === undefined) throw new TypeError(`core has no procedure ${path}`);
    const url = `${origin}${RPC_PATH}/${path}`;
    const answer = await rpcCall({ url, type, input, headers, fetch: sending }).catch((error: unknown) => {
      throw failureOf(error, origin);
    });
    return checkedMedia(path, answer, origin);
  };

  const node = (path: string[]): unknown =>
    new Proxy(() => {}, {
      get: (_target, key) => (typeof key === 'string' && key !== 'then' ? node([...path, key]) : undefined),
      apply: (_target, _this, args: unknown[]) => call(path.join('.'), args[0]),
    });
  // The proxy answers every path the contract's type allows; `call` refuses one the manifest lacks.
  return node([]) as CoreCaller;
}
