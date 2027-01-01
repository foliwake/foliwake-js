import { Errors, Flags } from '@oclif/core';

import { CliCommand } from '../cli-command.js';
import { devProblem, isRemote, withRemoteValue } from '../dev/flags.js';
import type { StopListeners } from '../dev/signal-stop.js';
import { UsageError } from '../dev/start.js';
import { type LocalRuntime, localRuntime } from '../local-runtime.js';
import { PROJECT_FILE, announce } from '../project-folder.js';

/**
 * With the engine registered, the engine serves `dev`: its working files, and with --remote its own remote mode
 * (with the block catalog, which needs its renderer). Without it, local mode runs the engine's `dev` in Docker
 * (dev/container.ts) and --remote is served by this package.
 */
const ENGINE = localRuntime() !== null;

const IMAGE_FLAG =
  'without the engine on this computer: the Foliwake image dev runs in (default: the image of the Docker ' +
  'instance this folder is linked to, or of the only one; else ghcr.io/foliwake/foliwake:main)';

/** The container has this folder and nothing else of the computer. */
const DRAFTS_IN_DOCKER =
  'Note: the project names the folder of its draft pictures. Docker sees this folder only: drafts outside of it are ' +
  'not shown. The Foliwake engine on this computer shows them.';

interface EngineDevFlags {
  port?: number;
  watch?: boolean;
  'watch-polling'?: boolean;
  content?: string;
  config?: string;
  site?: string;
  remote?: string;
  'remote-url'?: string;
  'remote-config'?: string;
  'remote-auth-env'?: string;
  'remote-auth-user'?: string;
}

/** --image chooses the container of local mode; null when it may be given here. */
function imageProblem(image: string | undefined, engine: boolean, remote: boolean): string | null {
  if (image === undefined) return null;
  if (remote) return '--image applies to local mode (without --remote).';
  if (engine) return '--image applies when dev runs in Docker; the engine on this computer serves dev here.';
  return null;
}

const ENGINE_EXAMPLES = [
  '<%= config.bin %> dev',
  '<%= config.bin %> dev --watch',
  '<%= config.bin %> dev --port 3001',
  '<%= config.bin %> dev --config foliwake.config.json --site a',
];

export default class Dev extends CliCommand {
  static summary = 'Serve working files with live diagnostics (http://127.0.0.1:3000)';

  static description = ENGINE
    ? "A server process, not a core operation: serves the working files (or the selected snapshot of the site's " +
      'source) with diagnostics, until Ctrl+C. With --remote: content from the deployed preview (default) or ' +
      'live site, code from this checkout.'
    : "A server process, not a core operation: the Foliwake engine's dev in a throwaway container of the " +
      'Foliwake image (Docker needed; this folder mounted, the port on 127.0.0.1) serves the working files with ' +
      'diagnostics, until Ctrl+C. With --remote, without Docker: content from the deployed preview (default) or ' +
      'live site, components/, scripts/ and styles/ from this checkout.';

  static examples = [
    ...ENGINE_EXAMPLES,
    '<%= config.bin %> dev --remote --watch            # in the frontend checkout: preview content, local code',
    '<%= config.bin %> dev --remote live --port 3001',
    '<%= config.bin %> dev --remote-url https://preview.foliwake.example --remote-auth-user owner ' +
      '--remote-auth-env PREVIEW_PASSWORD',
  ];

  static flags = {
    config: Flags.string({
      description: 'project configuration (default: $FOLIWAKE_CONFIG, else ./foliwake.config.json in this folder)',
    }),
    site: Flags.string({
      description: 'site id from the project configuration (required when it lists several sites)',
    }),
    content: Flags.string({
      description: "this folder instead of the site's content sources; refused when they need the page ledger",
    }),
    image: Flags.string({ description: IMAGE_FLAG, hidden: ENGINE }),
    port: Flags.integer({ min: 0, max: 65535, description: 'port to listen on (default 3000)' }),
    watch: Flags.boolean({
      description:
        'watch local components/, scripts/, styles/ and Markdown content and reload open ' +
        'browser pages after changes ' +
        '(one reload per burst of saves; problems are shown in the page until fixed). Without it, refresh by hand',
    }),
    'watch-polling': Flags.boolean({
      allowNo: true,
      description:
        'with --watch: detect code changes by polling file stats (default on macOS); --no-watch-polling: ' +
        'native file-system events (default elsewhere). Precedence: this flag, then ' +
        'FOLIWAKE_WATCH_POLLING=1|0, then CHOKIDAR_USEPOLLING, then the platform default',
    }),
    remote: Flags.string({
      helpValue: '[preview|live]',
      description:
        'content from the deployed preview (default) or live site, local components/, scripts/ and styles/; ' +
        'endpoints from ./foliwake.remote.json. Live only when named; never a fallback',
    }),
    'remote-url': Flags.string({
      description: 'remote mode with this site origin instead of foliwake.remote.json (https; http only for loopback)',
    }),
    'remote-auth-env': Flags.string({
      helpValue: 'NAME',
      description:
        'with --remote-url: NAME of the environment variable holding the HTTP Basic password ' +
        '(never the password itself)',
    }),
    'remote-auth-user': Flags.string({ description: 'with --remote-auth-env: the HTTP Basic user name' }),
    'remote-config': Flags.string({
      description: 'with --remote: another endpoints file than ./foliwake.remote.json (same format, secret-free)',
    }),
  };

  async run(): Promise<void> {
    const { flags } = await this.parse(Dev, withRemoteValue(this.argv));
    const engine = localRuntime();
    const problem = devProblem(flags) ?? imageProblem(flags.image, engine !== null, isRemote(flags));
    if (problem) throw new UsageError(problem);
    if (!engine && !isRemote(flags)) {
      const code = await this.serveInDocker(flags);
      if (code !== 0) this.exit(code);
      return;
    }
    if (engine) {
      const code = await this.serveWithEngine(engine, flags);
      if (code !== 0) this.exit(code);
      return;
    }
    const { startRemoteDev } = await import('../dev/start.js');
    const options = {
      remote: flags.remote === 'live' ? ('live' as const) : ('preview' as const),
      port: flags.port,
      watch: flags.watch,
      polling: flags['watch-polling'],
      remoteUrl: flags['remote-url'],
      remoteConfig: flags['remote-config'],
      remoteAuthEnv: flags['remote-auth-env'],
      remoteAuthUser: flags['remote-auth-user'],
    };
    await startRemoteDev(
      options,
      (line) => this.log(line),
      (stop) => this.stopOnSignal(stop),
    );
  }

  /** The engine serves `dev`, local or remote. */
  private serveWithEngine(engine: LocalRuntime, flags: EngineDevFlags): Promise<number> {
    const remote = isRemote(flags)
      ? {
          target: flags.remote === 'live' ? ('live' as const) : ('preview' as const),
          url: flags['remote-url'],
          config: flags['remote-config'],
          authEnv: flags['remote-auth-env'],
          authUser: flags['remote-auth-user'],
        }
      : undefined;
    const options = {
      port: flags.port,
      watch: flags.watch,
      polling: flags['watch-polling'],
      content: flags.content,
      config: flags.config,
      site: flags.site,
      remote,
    };
    const io = { log: (line: string) => this.log(line), warn: (line: string) => this.logToStderr(line) };
    return engine.dev(options, io);
  }

  /** Without the engine on this computer: the engine's `dev` in a throwaway container of the Foliwake image. */
  private async serveInDocker(flags: EngineDevFlags & { image?: string }): Promise<number> {
    const { processDockerContext } = await import('../docker/process-context.js');
    const { runDevInContainer } = await import('../dev/container.js');
    const { namesDraftsFolder } = await import('../media/project-drafts.js');
    if (namesDraftsFolder(flags.config ?? PROJECT_FILE)) announce(DRAFTS_IN_DOCKER);
    const request = {
      port: flags.port,
      watch: flags.watch,
      polling: flags['watch-polling'],
      content: flags.content,
      config: flags.config,
      site: flags.site,
      image: flags.image,
    };
    return runDevInContainer(processDockerContext(false), request);
  }

  /** Set by stopOnSignal(): settles when a signal has stopped the server. */
  private stopped: Promise<void> | null = null;

  /** On Ctrl+C or SIGTERM: closes the listeners, waits for the work that runs, exits. */
  private stopOnSignal(stop: StopListeners): void {
    const warn = (line: string) => this.logToStderr(line);
    this.stopped = import('../dev/signal-stop.js').then(({ stopOnSignals }) =>
      stopOnSignals({ stop, exit: (code) => process.exit(code), warn }),
    );
  }

  // The command is done when a signal stopped the server, not when its listener started.
  protected async _run<T>(): Promise<T> {
    const result = await super._run<T>();
    if (this.stopped) await this.stopped;
    return result;
  }

  // Printed as they are: these messages name flags, paths and variables that a wrap would break.
  protected async catch(error: Error & { exitCode?: number }): Promise<unknown> {
    if (error instanceof Errors.CLIError || error instanceof Errors.ExitError) return super.catch(error);
    const { dockerExit } = await import('../docker/process-context.js');
    const exit = error instanceof UsageError ? { message: error.message, code: 2 } : dockerExit(error);
    if (!exit) return super.catch(error);
    this.logToStderr(exit.message);
    return this.exit(exit.code);
  }
}
