// The engine's hook. The Foliwake engine (a checkout or its Docker image) is the same `foliwake` command with
// this package as an oclif plugin: before oclif loads the commands, it registers its local runtime here.
// Then every core command also runs on this computer (`--config`, `$FOLIWAKE_CONFIG`, a folder with
// foliwake.config.json), and the engine serves `dev` (local content, and its own --remote). Without a
// registration, local flags answer "needs the Foliwake engine" and every command calls a server.
//
// Imported by the engine as `@foliwake/cli/local-runtime`, alone: nothing else of this package may load before
// the registration (command flags read it when their module loads).
import type { CoreCaller, CoreError } from '@foliwake/core-contract';

import type { Diagnostic } from './lib/diagnostics.js';

/** What a command opens the local runtime with. */
export interface LocalCoreOptions {
  /** `--config`, else undefined: the engine's default ($FOLIWAKE_CONFIG, then ./foliwake.config.json). */
  config: string | undefined;
  /** `--content`: this folder instead of the site's content sources (absolute). */
  content: string | undefined;
  debug: boolean;
}

/** The engine's core on this computer, open for one command. */
export interface LocalCore {
  core: CoreCaller;
  /** The configured sites (the default `--site` is the only one). */
  sites(): Promise<readonly { id: string }[]>;
  /** The site's settle delay, which default waits start from. */
  settleDelayMs(site: string): Promise<number>;
  /** Removes a state lock left by a process that is gone; the line to print. */
  breakLock(site: string): Promise<string>;
  /** Takes no new work and waits for what runs. */
  close(): Promise<void>;
}

/** `foliwake dev --remote`, served by the engine. */
export interface LocalDevRemote {
  target: 'preview' | 'live';
  url: string | undefined;
  config: string | undefined;
  authEnv: string | undefined;
  authUser: string | undefined;
}

/** `foliwake dev`: local content, or with `remote` the deployed site's. */
export interface LocalDevOptions {
  port: number | undefined;
  watch: boolean | undefined;
  polling: boolean | undefined;
  content: string | undefined;
  config: string | undefined;
  site: string | undefined;
  remote: LocalDevRemote | undefined;
}

export interface LocalDevIo {
  log(line: string): void;
  warn(line: string): void;
}

export interface TimedOptions {
  requested: boolean;
  json: boolean;
}

/** Which working files `namedPictures` reads. */
export interface NamedPicturesOptions {
  /** `--config`; undefined: the project the engine chooses for this folder. */
  config: string | undefined;
  /** The site on the server; the only site of a project is meant whatever its id is. */
  site: string | undefined;
  /** `--content`: this folder instead of the site's content sources. */
  content: string | undefined;
}

/** One place of a page that names an item of the media catalog. */
export interface NamedPicture {
  /** As it is written after `asset:`: a path, a former path or `~<id>`. */
  name: string;
  /** From the folder the command runs in. */
  file: string;
  line: number;
  page: { id: string | null; path: string | null };
}

export interface NamedPictures {
  /** How many pages were read. */
  pages: number;
  named: NamedPicture[];
  /** What could not be read, and so may name any item; `line` null: the whole file or folder. */
  unread: { file: string; line: number | null; why: string }[];
  /** Sources whose pages are not files on this computer. */
  elsewhere: { source: string; plugin: string }[];
}

/** Which working files `assetReferences` checks, and against whose media catalog. */
export interface AssetReferencesOptions extends NamedPicturesOptions {
  /** The address of the server that has `site`: the files here must be of that site on that server. */
  server: string | undefined;
}

/** Where a name stands: `name` as it is written after `asset:`, the file from the folder the command runs in. */
export type NamePlace = Pick<NamedPicture, 'name' | 'file' | 'line'>;

/** What the engine's check of a page says of one reference, with the name it is about. */
export interface ReferenceProblem extends Omit<Diagnostic, 'file'>, NamePlace {}

/** A former name of an item; it works, and `path` is the present one. */
export interface FormerName extends NamePlace {
  path: string;
}

/** Who said what the names mean. */
export type ReferencesAnswer =
  /** `by`: the address of the server, or that it is the site's own catalog. */
  | { state: 'answered'; by: string }
  /** Nobody could be asked, so no name was looked up. */
  | { state: 'unanswered'; why: string; fix: string }
  /** The working files here are of this other site, so nobody was asked. */
  | { state: 'other-site'; site: string; by: string }
  /** The pages have no name to ask about. */
  | { state: 'not-asked' };

export interface AssetReferences {
  /** How many pages were read. */
  pages: number;
  /** How many places name an item. */
  references: number;
  catalog: ReferencesAnswer;
  /** False: something here was not read or not checked, or nobody was asked. `elsewhere` does not count. */
  complete: boolean;
  problems: ReferenceProblem[];
  former: FormerName[];
  /** What was not read, and references that were not checked to the end. */
  unread: NamedPictures['unread'];
  /** Sources whose pages are not files on this computer. */
  elsewhere: NamedPictures['elsewhere'];
}

/** Which project `projectDrafts` tells of. */
export interface ProjectDraftsOptions {
  /** `--config`; undefined: the project the engine chooses for this folder. */
  config: string | undefined;
  /** The site on the server; the only site of a project is meant whatever its id is. */
  site: string | undefined;
}

/** A place on the way to a draft picture. */
export interface DraftStep {
  /** Absolute. */
  path: string;
  /** From the folder the command runs in, `/`-separated. */
  shown: string;
}

/** The folder of draft pictures of a project; it need not exist. */
export interface DraftsFolder extends DraftStep {
  /** The steps that may be no link, the folder itself last. */
  guarded: DraftStep[];
  /** Whether the project configuration names it; else it is the usual place. */
  isNamed: boolean;
}

export interface ProjectDrafts {
  drafts: DraftsFolder;
  /** The usual place, when the project names another folder: pictures left there are not shown. */
  former: DraftsFolder | null;
  /** The folder whose link `dev` asks about the names of pictures. */
  codeRoot: string;
}

/** What the engine gives this CLI. */
export interface LocalRuntime {
  /** True when this folder has a local configuration (./foliwake.config.json). */
  folderConfig(cwd: string): boolean;
  open(options: LocalCoreOptions): LocalCore;
  /** Anything a command threw, as core's error and its cause (the engine knows its own failures). */
  failure(error: unknown): Promise<{ coreError: CoreError; cause: unknown }>;
  /** Phase timings of a command (`--timings`, FOLIWAKE_TIMINGS); also for calls to a server. */
  timed<T>(name: string, options: TimedOptions, fn: () => Promise<T>): Promise<T>;
  /** The command as the entry of its trace (OTEL_EXPORTER_OTLP_ENDPOINT). */
  traced<T>(name: string, fn: () => Promise<T>): Promise<T>;
  /**
   * Serves `dev` until Ctrl+C or SIGTERM stops it (the engine stops it, as its other servers); prints its own
   * errors. Resolves to the exit code: 0, 1 (failed), 2 (a refused command line).
   */
  dev(options: LocalDevOptions, io: LocalDevIo): Promise<number>;
  /**
   * `create` made a project in `folder`: the engine trusts the configuration it wrote, so `dev` and local
   * commands run there at once. Resolves to a line to print when that failed, else null.
   */
  created(folder: string): Promise<string | null>;
  /** Where the working files of a project name items of the media catalog; absent: the engine is older. */
  namedPictures?(options: NamedPicturesOptions): Promise<NamedPictures>;
  /** Whether every `asset:` name in the working files leads to something its place can use; absent: older engine. */
  assetReferences?(options: AssetReferencesOptions): Promise<AssetReferences>;
  /** Where the draft pictures of a project are; null: there is no configuration here. Absent: the engine is older. */
  projectDrafts?(options: ProjectDraftsOptions): Promise<ProjectDrafts | null>;
}

// One registration per process, also when two copies of this module are loaded (a symlinked plugin).
const KEY = Symbol.for('@foliwake/cli/local-runtime');
const slot = globalThis as { [KEY]?: LocalRuntime };

/** Called by the engine before oclif loads the commands. */
export function registerLocalRuntime(runtime: LocalRuntime): void {
  slot[KEY] = runtime;
}

/** The engine's runtime, or null in the CLI alone. */
export function localRuntime(): LocalRuntime | null {
  return slot[KEY] ?? null;
}
