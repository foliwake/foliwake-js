// A sign-in in the middle of another command (`create`, `connect`).
import { takeInterrupt } from '../files/interrupt.js';

export interface SignInHereOptions {
  /** Keep the token in the 0600 file even when a system keychain works (`--insecure-storage`). */
  insecureStorage: boolean;
}

/** An error's message without its final full stop, to end a sentence of ours. */
const withoutStop = (message: string) => message.replace(/\.+$/, '');

/**
 * `foliwake login <origin>` inline, for `create` and `connect`: Ctrl+C stops only the wait, a failure is printed;
 * false in both cases. Ctrl+C after the token was kept gives false too: the sign-in stays, the command does not go on.
 */
export async function signInHere(origin: string, { insecureStorage }: SignInHereOptions): Promise<boolean> {
  const { deviceSignIn } = await import('./sign-in.js');
  const controller = new AbortController();
  const release = takeInterrupt(() => controller.abort());
  try {
    const signed = await deviceSignIn(origin, {
      browser: true,
      tty: process.stdout.isTTY === true,
      insecureStorage,
      log: (text) => void process.stderr.write(text),
      signal: controller.signal,
    });
    const { serverDisplay } = await import('./servers.js');
    process.stdout.write(`Signed in to ${serverDisplay(origin)} as ${signed.email ?? signed.grant.principal}.\n`);
    return !controller.signal.aborted;
  } catch (error) {
    const { SignInCancelled } = await import('./device-login.js');
    const cancelled = error instanceof SignInCancelled;
    const why = cancelled ? 'was cancelled' : `failed: ${withoutStop((error as Error).message)}`;
    process.stderr.write(`The sign-in to ${origin} ${why}.\n`);
    return false;
  } finally {
    release();
  }
}
