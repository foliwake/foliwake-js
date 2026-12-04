// Where this computer keeps the CLI token of each server: the OS keychain (macOS Keychain, a Linux Secret
// Service that stores), else a 0600 file (also when asked for: --insecure-storage). The service name and account
// keys are the engine CLI's, so either CLI reads a sign-in the other made. `FOLIWAKE_TOKEN` (CI) is read by the
// caller and stores nothing.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { configDir, setting } from '../settings.js';
import type { CredentialStoreKind } from './servers.js';

export interface CredentialStore {
  kind: CredentialStoreKind;
  get(key: string): string | null;
  set(key: string, token: string): void;
  delete(key: string): void;
}

export class CredentialStoreError extends Error {}

const serviceName = (env: NodeJS.ProcessEnv) => setting('KEYCHAIN_SERVICE', env) ?? 'foliwake';

type Run = (command: string, args: string[], input?: string) => { status: number | null; stdout: string };

/** Runs a keychain's tool with this environment (its PATH finds `secret-tool`). */
function runner(env: NodeJS.ProcessEnv): Run {
  return (command, args, input) => {
    const options = { input, env: { ...process.env, ...env }, encoding: 'utf8' as const, timeout: 15_000 };
    const result = spawnSync(command, args, { ...options, stdio: 'pipe' });
    if (result.error) throw new CredentialStoreError(`${command} could not run: ${result.error.message}`);
    return { status: result.status, stdout: result.stdout };
  };
}

/** Keys and tokens hold no quotes (a key is an origin or "cloud"; a token is base64url). */
function quoted(value: string): string {
  if (/["\\\s]/.test(value)) throw new CredentialStoreError('This value cannot be stored in the keychain.');
  return `"${value}"`;
}

// Values go through `security -i` on stdin, so the token is never in a process's arguments.
function keychain(service: string, run: Run): CredentialStore {
  const security = '/usr/bin/security';
  return {
    kind: 'keychain',
    get(key) {
      const found = run(security, ['find-generic-password', '-s', service, '-a', key, '-w']);
      return found.status === 0 ? found.stdout.trim() || null : null;
    },
    set(key, token) {
      const command = `add-generic-password -U -s ${quoted(service)} -a ${quoted(key)} -w ${quoted(token)}\n`;
      const result = run(security, ['-i'], command);
      if (result.status !== 0) throw new CredentialStoreError('The macOS Keychain refused to store the token.');
    },
    delete(key) {
      run(security, ['delete-generic-password', '-s', service, '-a', key]);
    },
  };
}

const SECRET_SERVICE_REFUSED =
  'The Secret Service refused to store the token: it needs a running Secret Service (such as gnome-keyring), ' +
  'not only libsecret-tools.';

function secretService(service: string, run: Run): CredentialStore {
  return {
    kind: 'secret-service',
    get(key) {
      const found = run('secret-tool', ['lookup', 'service', service, 'account', key]);
      return found.status === 0 ? found.stdout.trim() || null : null;
    },
    set(key, token) {
      const args = ['store', `--label=Foliwake ${key}`, 'service', service, 'account', key];
      const result = run('secret-tool', args, token);
      if (result.status !== 0) throw new CredentialStoreError(SECRET_SERVICE_REFUSED);
    },
    delete(key) {
      run('secret-tool', ['clear', 'service', service, 'account', key]);
    },
  };
}

function readFileStore(where: string): Record<string, string> {
  try {
    return JSON.parse(readFileSync(where, 'utf8')) as Record<string, string>;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw error;
  }
}

function writeFileStore(where: string, all: Record<string, string>): void {
  mkdirSync(path.dirname(where), { recursive: true, mode: 0o700 });
  const temp = `${where}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(all, null, 2)}\n`, { mode: 0o600 });
  renameSync(temp, where);
}

/** The 0600 file of the file store. */
export function credentialsFile(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(configDir(env), 'credentials.json');
}

function file(env: NodeJS.ProcessEnv): CredentialStore {
  const where = credentialsFile(env);
  return {
    kind: 'file',
    get: (key) => readFileStore(where)[key] ?? null,
    set: (key, token) => writeFileStore(where, { ...readFileStore(where), [key]: token }),
    delete(key) {
      const all = readFileStore(where);
      if (!(key in all)) return;
      delete all[key];
      writeFileStore(where, all);
    },
  };
}

/** The store of this kind, as a profile names it. */
export function credentialStore(kind: CredentialStoreKind, env: NodeJS.ProcessEnv = process.env): CredentialStore {
  if (kind === 'keychain') return keychain(serviceName(env), runner(env));
  if (kind === 'secret-service') return secretService(serviceName(env), runner(env));
  return file(env);
}

/** The store a new sign-in uses, and the line that says so when it is the file. */
export interface StoreChoice {
  store: CredentialStore;
  notice: string | null;
}

export interface StoreOptions {
  /** Use the file even when a system keychain works (`--insecure-storage`). */
  insecureStorage: boolean;
  /** For tests: the platform to choose for (default: this one). */
  platform?: NodeJS.Platform;
}

const PROBE_ACCOUNT = 'foliwake-probe';
const PROBE_VALUE = 'probe';

/** Whether this Secret Service stores: a dummy item is stored, read back and cleared. */
function secretServiceStores(store: CredentialStore): boolean {
  try {
    store.set(PROBE_ACCOUNT, PROBE_VALUE);
    return store.get(PROBE_ACCOUNT) === PROBE_VALUE;
  } catch {
    return false;
  } finally {
    clearProbe(store);
  }
}

function clearProbe(store: CredentialStore): void {
  try {
    store.delete(PROBE_ACCOUNT);
  } catch {
    // No tool to clear with: nothing was stored either.
  }
}

/** The OS keychain of this computer, or null: macOS Keychain; a Linux Secret Service only when it stores. */
function systemKeychain(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): CredentialStore | null {
  if (platform === 'darwin') return credentialStore('keychain', env);
  if (platform !== 'linux') return null;
  const store = credentialStore('secret-service', env);
  return secretServiceStores(store) ? store : null;
}

/** "kept in <file> (readable only by you)": 0600 means that on POSIX systems, not on Windows. */
export function fileWhere(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  const only = platform === 'win32' ? '' : ' (readable only by you)';
  return `kept in ${credentialsFile(env)}${only}`;
}

function noKeychainNotice(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string {
  return `No system keychain here: the token is ${fileWhere(env, platform)}.`;
}

/**
 * The store a new sign-in uses: the OS keychain when it works, else the 0600 file with a notice; the file
 * also when `insecureStorage` asks for it. Never throws: probing a keychain that fails means the file.
 */
export function storeForSignIn(options: StoreOptions, env: NodeJS.ProcessEnv = process.env): StoreChoice {
  const platform = options.platform ?? process.platform;
  if (options.insecureStorage) return { store: file(env), notice: `The token is ${fileWhere(env, platform)}.` };
  const system = systemKeychain(platform, env);
  return system ? { store: system, notice: null } : { store: file(env), notice: noKeychainNotice(env, platform) };
}
