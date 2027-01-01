// `docker backup-timer`: a systemd service with its timer, and a line for cron, which back up an instance to its bucket
// every night. They are printed, never installed. Each names all by its absolute path: a timer has another PATH, and no
// shell that would set one.
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { COMMAND, configDir } from '../../settings.js';
import { isExecutableFile } from '../../update/package-manager.js';
import { type DockerContext, DockerUsageError } from '../context.js';
import { engineEndpoint } from '../mounts.js';
import { printable } from '../runner.js';
import { shellWord } from '../shell-word.js';
import { requireBackupEnv } from './send.js';

const HOUR = 3;
const MINUTE = 17;
const TIME = `${String(HOUR).padStart(2, '0')}:${MINUTE}`;
const KEEP_LOCAL = 7;
const SYSTEM_PATH = ['/usr/local/sbin', '/usr/local/bin', '/usr/sbin', '/usr/bin', '/sbin', '/bin'];
/** What says how `docker` reaches an engine with TLS, beside a context. */
const TLS_SETTINGS = ['DOCKER_TLS', 'DOCKER_TLS_VERIFY', 'DOCKER_CERT_PATH'];

export interface Programs {
  node: string;
  /** The program of this CLI. */
  cli: string;
  user: string;
}

const ownPrograms = (): Programs => ({
  node: process.execPath,
  cli: fileURLToPath(new URL('../../bin.js', import.meta.url)),
  user: os.userInfo().username,
});

/** `npx` and its like keep the program for one run. */
const ONE_OFF = /\/_npx\/|\/pnpm\/dlx\/|\/bunx-|\/dlx-\d+\//i;

function dockerFolder(env: NodeJS.ProcessEnv): string {
  const folders = (env.PATH ?? '').split(path.delimiter).filter((folder) => path.isAbsolute(folder));
  const found = folders.find((folder) => isExecutableFile(path.join(folder, 'docker')));
  if (found) return found;
  throw new DockerUsageError('The folder of the `docker` command is not in PATH as an absolute path.');
}

/** The engine is pinned by its address. A context can be switched later, and one from elsewhere must not win. */
function environmentOf(env: NodeJS.ProcessEnv, host: string): [string, string][] {
  const folders = [...new Set([dockerFolder(env), ...SYSTEM_PATH])];
  return [
    ['PATH', folders.join(':')],
    ['FOLIWAKE_CONFIG_DIR', configDir(env)],
    ['DOCKER_HOST', host],
    ['DOCKER_CONTEXT', ''],
    ...(env.DOCKER_CONFIG ? [['DOCKER_CONFIG', env.DOCKER_CONFIG] as [string, string]] : []),
  ];
}

/** In double quotes, with what systemd would read as something else escaped. */
const unitWord = (text: string): string => `"${text.replace(/[\\"]/g, '\\$&').replaceAll('%', '%%')}"`;

/** A word of a command: there `$` begins a variable too. */
const execWord = (text: string): string =>
  /^[\w@+=:,./-]+$/.test(text) ? text : unitWord(text).replaceAll('$', '$$$$');

/** cron ends a command at `%`, also inside quotes. */
const cronWord = (text: string): string => shellWord(text).replaceAll('%', '\\%');

function serviceUnit(name: string, command: readonly string[], environment: readonly [string, string][], user: string) {
  return [
    '[Unit]',
    `Description=Encrypted backup of the Foliwake instance ${name}`,
    'Wants=network-online.target',
    'After=network-online.target docker.service',
    '',
    '[Service]',
    'Type=oneshot',
    `User=${user}`,
    ...environment.map(([key, value]) => `Environment=${unitWord(`${key}=${value}`)}`),
    `ExecStart=${command.map(execWord).join(' ')}`,
  ];
}

const timerUnit = (name: string): string[] => [
  '[Unit]',
  `Description=Every night: encrypted backup of the Foliwake instance ${name}`,
  '',
  '[Timer]',
  `OnCalendar=*-*-* ${TIME}:00`,
  'RandomizedDelaySec=15min',
  'Persistent=true',
  '',
  '[Install]',
  'WantedBy=timers.target',
];

/** What `docker backup-timer` prints. `host`: the engine that the instance is on. */
export function timerLines(
  env: NodeJS.ProcessEnv,
  name: string,
  host: string,
  programs: Programs = ownPrograms(),
): string[] {
  const { node, cli, user } = programs;
  if (ONE_OFF.test(cli)) {
    throw new DockerUsageError(
      'This `foliwake` runs from a folder for one run, which will be gone when the timer needs it. Install it first: ' +
        'npm install --global @foliwake/cli',
    );
  }
  const command = [node, cli, 'docker', 'backup', name, '--to-remote', '--keep-local', String(KEEP_LOCAL)];
  const environment = environmentOf(env, host);
  const unit = `foliwake-backup-${name}`;
  const cron = [...environment.map(([key, value]) => `${key}=${cronWord(value)}`), ...command.map(cronWord)];
  return [
    `# Nothing was installed. Linux with systemd: /etc/systemd/system/${unit}.service`,
    ...serviceUnit(name, command, environment, user),
    '',
    `# /etc/systemd/system/${unit}.timer`,
    ...timerUnit(name),
    '',
    '# Then:',
    `#   sudo systemctl daemon-reload && sudo systemctl enable --now ${unit}.timer`,
    `#   sudo systemctl start ${unit}.service    # once now; then: journalctl -u ${unit}.service`,
    '',
    `# Or with cron (crontab -e, as ${user}):`,
    `${MINUTE} ${HOUR} * * * ${cron.join(' ')}`,
    '',
    `# ${TIME} is the local time of this computer, and systemd adds up to 15 minutes. When the computer was off or`,
    '# asleep then, systemd runs the backup once it is back; cron leaves that night out.',
    `# The ${KEEP_LOCAL} newest archives with a verified copy stay on this computer.`,
    '# A run that fails has an exit code other than 0.',
    `# For a monitor: foliwake docker backup-status ${name}    # 1: no good copy, or older than 30 hours`,
  ];
}

/** The address of the present engine, when it alone leads there again: a timer has nothing else to go by. */
async function pinnedHost(ctx: DockerContext, name: string): Promise<string> {
  const { host, needsMore } = await engineEndpoint(ctx);
  if (host === '') {
    throw new DockerUsageError('Docker does not say where its engine runs, so a timer could back up another one.');
  }
  if (!needsMore && !TLS_SETTINGS.some((key) => ctx.env[key])) return host;
  throw new DockerUsageError(
    `The Docker engine at ${printable(host)} is reached with TLS settings, which a printed timer cannot carry along. ` +
      `Run this on the computer of the engine itself, or write a timer of your own for \`${COMMAND} docker backup ` +
      `${name} --to-remote\`.`,
  );
}

export async function runBackupTimer(ctx: DockerContext, name: string): Promise<number> {
  requireBackupEnv(ctx, name);
  const host = await pinnedHost(ctx, name);
  for (const line of timerLines(ctx.env, name, host)) ctx.out(line);
  return 0;
}
