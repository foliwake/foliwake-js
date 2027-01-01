// The device-code sign-in of `foliwake login`, shared with `create` and `connect` when they need one: the code
// and the approval page on stderr, the browser opened in a terminal, the token kept in the credential store
// and the server made the default. It never prints the token, and never leaves an issued token it did not keep.
import { COMMAND, openBrowser } from '../settings.js';
import {
  type CredentialStore,
  CredentialStoreError,
  credentialStore,
  fileWhere,
  storeForSignIn,
} from './credentials.js';
import {
  SignInCancelled,
  SignInError,
  TOKEN_LIFETIME,
  abortableSleep,
  revokeToken,
  soonAfter,
  startDeviceSignIn,
  waitForSignIn,
} from './device-login.js';
import { createRemoteCaller } from './remote-caller.js';
import { CLOUD_NOTE, type Grant, cloudOrigin } from './servers.js';
import { type NewSignIn, rehomeMovedSignIn, saveSignIn } from './session.js';

export interface SignInOptions {
  /** Open the approval page in the browser (only when `tty`). */
  browser: boolean;
  tty: boolean;
  /** Keep the token in the 0600 file even when a system keychain works. */
  insecureStorage: boolean;
  /** Where the code, the address and warnings go. */
  log: (text: string) => void;
  /** Make the server the default even when another one is (`login --default`). */
  makeDefault?: boolean;
  /** Aborting before the token is kept ends the sign-in (SignInCancelled); a token issued meanwhile is revoked. */
  signal?: AbortSignal;
  env?: NodeJS.ProcessEnv;
  /** For tests: the platform whose keychain is used (default: this one). */
  platform?: NodeJS.Platform;
}

export interface SignedIn {
  origin: string;
  grant: Grant;
  email: string | null;
  store: CredentialStore['kind'];
}

type Log = (text: string) => void;

/** A sign-in by the same name issued elsewhere (the cloud moved) is kept there, or revoked there. */
async function settleMovedSignIn(origin: string, log: Log, env: NodeJS.ProcessEnv, signal?: AbortSignal) {
  const moved = rehomeMovedSignIn(origin, env);
  if (moved && 'kept' in moved) {
    const logout = `\`${COMMAND} logout ${moved.kept}\``;
    log(`Your earlier sign-in, made at ${moved.kept}, is kept as a sign-in to ${moved.kept}; ${logout} revokes it.\n`);
  }
  if (!moved || !('orphan' in moved)) return;
  const { issuer, token } = moved.orphan;
  const revoked = issuer !== null && token !== null && (await revokeToken(issuer, token, soonAfter(signal)));
  if (signal?.aborted) {
    // Not replaced: the new sign-in is cancelled.
    if (revoked) log(`Your earlier sign-in, made at ${issuer}, was revoked there.\n`);
    return;
  }
  const where = issuer ? `, made at ${issuer},` : '';
  log(
    revoked
      ? `Your earlier sign-in, made at ${issuer}, was revoked there and replaced.\n`
      : `Warning: your earlier sign-in${where} could not be revoked and is replaced here; ` +
          `it stays valid there until ${TOKEN_LIFETIME}.\n`,
  );
}

interface Saved {
  superseded: string | null;
  store: CredentialStore;
}

/** Saves into the 0600 file; a failure there is a CredentialStoreError naming the file. */
function saveInFile(signIn: NewSignIn, env: NodeJS.ProcessEnv): Saved {
  const store = credentialStore('file', env);
  try {
    return { superseded: saveSignIn({ ...signIn, store }, env), store };
  } catch (error) {
    throw new CredentialStoreError(`The token could not be saved in the file: ${(error as Error).message}`);
  }
}

/** Saves the sign-in; a keychain that refuses it after all (after the approval) gives way to the file. */
function saveOrFallBack(signIn: NewSignIn, log: Log, env: NodeJS.ProcessEnv, platform?: NodeJS.Platform): Saved {
  if (signIn.store.kind === 'file') return saveInFile(signIn, env);
  try {
    return { superseded: saveSignIn(signIn, env), store: signIn.store };
  } catch (error) {
    const saved = saveInFile(signIn, env);
    const refused = (error as Error).message.replace(/\.$/, '');
    log(`${refused}. The token is ${fileWhere(env, platform)} instead.\n`);
    return saved;
  }
}

/** The issued token could not be kept here: revoke it rather than leave it valid and unknown. */
async function revokeUnkept(origin: string, token: string, log: Log, signal?: AbortSignal): Promise<void> {
  const revoked = await revokeToken(origin, token, soonAfter(signal));
  log(
    revoked
      ? `The sign-in was not kept on this computer; ${origin} revoked its new token.\n`
      : `The sign-in was not kept on this computer and ${origin} could not revoke its new token; ` +
          `it expires ${TOKEN_LIFETIME}.\n`,
  );
}

interface Issued {
  origin: string;
  token: string;
  email: string | null;
}

/** Keeps an approved sign-in (the token, its grant and profile); on any failure the token is revoked. */
type Kept = Saved & { grant: Grant };

function refuseCancelled(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new SignInCancelled();
}

/** Who the token signs in; Ctrl+C ends the request at once. */
function grantOf(origin: string, token: string, signal: AbortSignal | undefined): Promise<Grant> {
  const abortable: typeof fetch = (input, init) => fetch(input, signal ? { ...init, signal } : init);
  return createRemoteCaller({ origin, token, fetch: abortable }).whoami();
}

async function keepIssued(issued: Issued, store: CredentialStore, options: SignInOptions): Promise<Kept> {
  const { origin, token, email } = issued;
  const { log, makeDefault = false, env = process.env, platform, signal } = options;
  try {
    refuseCancelled(signal);
    const grant = await grantOf(origin, token, signal);
    refuseCancelled(signal);
    await settleMovedSignIn(origin, log, env, signal);
    refuseCancelled(signal);
    const saved = saveOrFallBack({ origin, token, grant, store, email, makeDefault }, log, env, platform);
    return { ...saved, grant };
  } catch (error) {
    await revokeUnkept(origin, token, log, signal);
    refuseCancelled(signal);
    throw error;
  }
}

/** The earlier sign-in of this computer would stay valid on the server until it expired. */
async function revokeSuperseded(origin: string, superseded: string | null, log: Log, signal?: AbortSignal) {
  if (!superseded || (await revokeToken(origin, superseded, soonAfter(signal)))) return;
  log(`Warning: ${origin} could not revoke this computer's earlier token; it expires ${TOKEN_LIFETIME}.\n`);
}

/**
 * Signs this computer in to `origin`; throws SignInError (SignInCancelled too) or CredentialStoreError.
 * The store is chosen (and a Linux keychain probed) before the code is shown.
 */
export async function deviceSignIn(origin: string, options: SignInOptions): Promise<SignedIn> {
  const { browser, tty, insecureStorage, log, signal, env = process.env, platform } = options;
  const choice = storeForSignIn({ insecureStorage, platform }, env);
  if (choice.notice) log(`${choice.notice}\n`);
  const start = await startDeviceSignIn(origin, signal).catch((error: unknown) => {
    throw cloudHint(error, origin, env);
  });
  log(`Your one-time code: ${start.userCode}\nApprove it at ${start.verificationUriComplete}\n`);
  if (browser && tty) openBrowser(start.verificationUriComplete);
  log('Waiting for approval…\n');
  const wait = signal ? { sleep: abortableSleep(signal), signal: soonAfter(signal) } : {};
  const { token, email } = await waitForSignIn(origin, start, wait);
  const kept = await keepIssued({ origin, token, email }, choice.store, options);
  await revokeSuperseded(origin, kept.superseded, log, signal);
  return { origin, grant: kept.grant, email, store: kept.store.kind };
}

/** The cloud is not available yet: say so instead of only "cannot be reached". */
export function cloudHint(error: unknown, origin: string, env: NodeJS.ProcessEnv = process.env): unknown {
  if (!(error instanceof SignInError) || origin !== cloudOrigin(env)) return error;
  if (error.code !== 'SERVER_UNREACHABLE' && error.code !== 'SERVER_FAILED') return error;
  return new SignInError(error.code, `${error.message} ${CLOUD_NOTE}`);
}
