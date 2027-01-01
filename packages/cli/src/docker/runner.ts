// How `foliwake docker` runs the docker CLI: execFile without a shell (arguments are never parsed
// by one), output captured for `--format json`; with the terminal attached for `logs -f` and `exec`;
// or with its progress shown and its errors captured, for pulls. Tests give their own runner
// (test/helpers/fake-docker.js).
import { execFile, spawn, spawnSync } from 'node:child_process';

export interface DockerResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface DockerCall {
  /** The process environment of the call (default: the command's own). */
  env?: NodeJS.ProcessEnv;
  /** Ends the call. */
  signal?: AbortSignal;
}

export interface DockerRunner {
  /** `docker <args>`, output captured. Never throws for a non-zero exit: the code says it. */
  run(args: readonly string[], call?: DockerCall): Promise<DockerResult>;
  /** `docker <args>` with this terminal's input and output; the exit code. */
  attached(args: readonly string[], call?: DockerCall): Promise<number>;
  /** `docker <args>` while this process waits, for a signal's cleanup: nothing asynchronous runs any more then. */
  runNow(args: readonly string[]): DockerResult;
  /** `docker <args>` with its stdout on this process's stderr (progress, drawn in a terminal); its stderr captured. */
  shown(args: readonly string[], call?: DockerCall): Promise<DockerResult>;
}

/** The settings of `docker backup-setup`: `docker` needs none of them, and its environment can be read. */
const BACKUP_SETTING = /^FOLIWAKE_BACKUP_/;

/** The environment of a docker process: the given one, without the key of a bucket. */
export function clientEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([key]) => !BACKUP_SETTING.test(key)));
}

/** Docker itself could not be started (not installed, not on PATH). */
export class DockerMissing extends Error {}

/** The longest a cleanup waits for docker, in ms. */
const CLEANUP_MS = 30_000;
const MAX_OUTPUT = 64 * 1024 * 1024;

export const execDocker: DockerRunner = {
  run(args, call = {}) {
    return new Promise((resolve, reject) => {
      execFile(
        'docker',
        [...args],
        { env: clientEnv(call.env), maxBuffer: MAX_OUTPUT, encoding: 'utf8', signal: call.signal },
        (error, stdout, stderr) => {
          const failure = error as (NodeJS.ErrnoException & { code?: unknown }) | null;
          if (failure && failure.code === 'ENOENT')
            return reject(
              new DockerMissing(
                'The `docker` command was not found. Install Docker (https://docs.docker.com/get-docker/) and try ' +
                  'again.',
              ),
            );
          const code = failure ? (typeof failure.code === 'number' ? failure.code : 1) : 0;
          resolve({ code, stdout, stderr });
        },
      );
    });
  },
  attached(args, call = {}) {
    return new Promise((resolve, reject) => {
      const child = spawn('docker', [...args], { env: clientEnv(call.env), stdio: 'inherit' });
      child.on('error', (error: NodeJS.ErrnoException) =>
        reject(error.code === 'ENOENT' ? new DockerMissing('The `docker` command was not found.') : error),
      );
      child.on('exit', (code, signal) => resolve(code ?? (signal ? 130 : 1)));
    });
  },
  runNow(args) {
    const ended = spawnSync('docker', [...args], { env: clientEnv(), encoding: 'utf8', timeout: CLEANUP_MS });
    return { code: ended.status ?? 1, stdout: ended.stdout ?? '', stderr: ended.stderr ?? '' };
  },
  shown(args, { env, signal } = {}) {
    return new Promise((resolve, reject) => {
      const child = spawn('docker', [...args], { env: clientEnv(env), signal, stdio: ['ignore', 2, 'pipe'] });
      let stderr = '';
      child.stderr!.setEncoding('utf8').on('data', (text: string) => (stderr += text));
      child.on('error', (error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') reject(new DockerMissing('The `docker` command was not found.'));
        else if (error.name !== 'AbortError') reject(error);
      });
      child.on('close', (code, by) => resolve({ code: code ?? (by ? 130 : 1), stdout: '', stderr }));
    });
  },
};

/** The JSON lines of `--format json` (one object per line; some commands print an array). */
export function jsonLines<T>(text: string): T[] {
  const trimmed = text.trim();
  if (trimmed === '') return [];
  if (trimmed.startsWith('[')) return JSON.parse(trimmed) as T[];
  return trimmed
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as T);
}

/** A docker call that failed: its first lines of stderr, for a message. */
export function failureText(result: DockerResult): string {
  const text = result.stderr.trim() || result.stdout.trim();
  return text.split('\n').slice(-6).join('\n') || `exit code ${result.code}`;
}

// C0 and C1 controls, DEL, and the line and bidirectional controls that could reorder what is shown.
const UNPRINTABLE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;

/**
 * Text Docker reports (labels, environment values) as it may be printed in a terminal: anyone who can
 * reach the engine can set it, so a control character is shown as its \u escape, never sent as is.
 */
export function printable(text: string): string {
  return text.replace(UNPRINTABLE, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`);
}
