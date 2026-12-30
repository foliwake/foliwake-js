// Base class of the `foliwake asset` commands (file-layer §6.3). They talk to the files API of a server, and to core
// for the items of its media catalog, always on the site of the folder's link: they are no core commands. Flags, output
// and exit codes of the ones the engine has too are those of its own `asset` commands.
// The server: --server, then the folder's link, then FOLIWAKE_SERVER, then the default server. The site: --site, else
// the folder's link. The key is this computer's sign-in to that server.
import { realpath } from 'node:fs/promises';
import path from 'node:path';

import { Command, Errors, Flags } from '@oclif/core';

import { EndedCommand, type FailedFile, type FileReport, type Progress, problemOf } from './asset-report.js';
import type { FilesClient } from './files/files-http.js';
import type { AddOptions, AddedItem, Catalog, ItemSource, MediaItem } from './media/add-item.js';
import type { ReplaceGuard } from './media/replace-guard.js';
import type { AskedSite } from './media/working-uses.js';
import { TransferDisplay } from './files/transfer-display.js';
import { harmless } from './lib/plain-text.js';
import type { Target } from './remote/servers.js';
import type { Refused } from './setting-hint.js';
import { COMMAND } from './settings.js';

const C = COMMAND;

const NO_SERVER = `Name a server: --server <url>, link this folder to a site, or \`${C} login\` first.`;
const NO_SITE = `Name the site: --site <id>, or run this in a folder linked to a site (\`${C} site link <id>\`).`;

/** The code of a command line that is refused, in the answer of --json. */
const REFUSED_LINE = 'USAGE';
/** What oclif adds to its refusals. */
const HELP_ADVICE = /\nSee more help with --help$/;

/** A command line the command refuses: printed as it is, exit status 2. */
export class UsageError extends Error {}

export interface AssetTargetFlags {
  server?: string | undefined;
  site?: string | undefined;
}

/** Asks a person; null: the command line answered already. */
export type Confirm = ((message: string) => Promise<boolean>) | null;

export abstract class AssetCommand extends Command {
  static enableJsonFlag = true;

  static baseFlags = {
    debug: Flags.boolean({ description: 'print the underlying error, paths included, on stderr', helpGroup: 'GLOBAL' }),
  };

  static targetFlags = {
    server: Flags.string({
      description: "the server (default: the folder's link, $FOLIWAKE_SERVER, your default server)",
    }),
    site: Flags.string({ description: "the site's id (default: the folder's link, .foliwake/connection.json)" }),
  };

  /** The file a command works on now, for the text of a refusal. */
  protected currentFile: string | undefined;
  /** What the command did so far, filled as it goes: --json prints it also when an error ends the command. */
  protected report: object = {};
  private client: FilesClient | null = null;
  private guard: ReplaceGuard | null = null;
  private display: TransferDisplay | null = null;

  /** The site this command line names, its server and the sign-in there, as they are now. */
  protected async signIn(flags: AssetTargetFlags) {
    const { target, site } = await this.namedSite(flags);
    return { target, origin: target.origin, site, token: await tokenOf(target.origin) };
  }

  /** The site this command line names and its server, whether or not this computer is signed in there. */
  private async namedSite(flags: AssetTargetFlags): Promise<{ target: Target; site: string }> {
    const target = await this.namedTarget(flags.server);
    const site = flags.site ?? (await linkedSite());
    if (site === null) throw new UsageError(NO_SITE);
    return { target, site };
  }

  /** The same for a command whose question the engine on this computer asks; says on stderr which site that is. */
  protected async askedSite(flags: AssetTargetFlags): Promise<AskedSite> {
    const { target, site } = await this.namedSite(flags);
    await this.saySite(flags, target, site);
    return { origin: target.origin, site };
  }

  private async saySite(flags: AssetTargetFlags, target: Target, site: string): Promise<void> {
    const { siteLine } = await import('./project-folder.js');
    this.say(siteLine(site, flags.site === undefined ? null : '--site', target));
  }

  /** The files API of the site this command line names; says on stderr which site and server that is. */
  protected async filesClient(flags: AssetTargetFlags): Promise<FilesClient> {
    const { target, site, token } = await this.signIn(flags);
    await this.saySite(flags, target, site);
    this.display = new TransferDisplay({ output: process.stderr, plain: this.jsonEnabled() });
    const { notingFetch } = await import('./update/notices.js');
    const fetch = notingFetch(target.origin);
    this.client = { origin: target.origin, site, token, fetch, onTransfer: this.display.show };
    return this.client;
  }

  /** The media catalog of the site this command line names. */
  protected async catalog(flags: AssetTargetFlags): Promise<Catalog> {
    return this.catalogOf(await this.filesClient(flags));
  }

  /** The media catalog of the site of `files`. */
  protected async catalogOf(files: FilesClient): Promise<Catalog> {
    const { remoteCallerFor } = await import('./remote/session.js');
    return { site: files.site, core: remoteCallerFor(files.origin), files };
  }

  /**
   * Adds one file to the catalog and says so; `quiet`: nothing is said of one that is there already. A picture that
   * several pages show is replaced only with `allPages`, or when a person says so (media/replace-guard.ts).
   */
  protected async addItem(
    files: FilesClient,
    source: ItemSource,
    how: { name: string; options: AddOptions; allPages: boolean; progress: Progress; quiet?: boolean },
  ): Promise<AddedItem> {
    const { addItem } = await import('./media/add-item.js');
    const { addedLine } = await import('./render/media.js');
    const catalog = await this.catalogOf(files);
    const guard = (this.guard ??= await this.replaceGuard(how.allPages));
    const options = { ...how.options, beforeReplace: (item: MediaItem) => guard.check(catalog, item) };
    const added = await addItem(catalog, source, how.name, options, how.progress);
    if (how.quiet && added.outcome === 'unchanged' && !added.storedAgain) return added;
    this.log(addedLine(added));
    if (!how.quiet) this.log(`  ${added.reference}`);
    return added;
  }

  private async replaceGuard(allPages: boolean): Promise<ReplaceGuard> {
    const { ReplaceGuard } = await import('./media/replace-guard.js');
    const { terminalConfirm } = await import('./project-publish.js');
    const confirm = this.jsonEnabled() ? null : terminalConfirm(process.stdin, process.stdout);
    return new ReplaceGuard({ allPages, confirm, say: (line) => this.say(line) });
  }

  /** How to ask before anything is sent. Refused with `notAsked` when nobody answered and there is nobody to ask. */
  protected async question(isAnswered: boolean, notAsked: string): Promise<Confirm> {
    if (isAnswered) return null;
    const { terminalConfirm } = await import('./project-publish.js');
    const confirm = this.jsonEnabled() ? null : terminalConfirm(process.stdin, process.stdout);
    if (!confirm) throw new UsageError(notAsked);
    return confirm;
  }

  /** All transfers of the command are over: the sum of several files. */
  protected transfersDone(): void {
    this.display?.finish();
  }

  /**
   * The path a command uses for a file or folder named on its command line, and the only one: where it really is, from
   * the folder the command runs in. Refused when it is outside that folder.
   */
  protected async assetPath(target: string): Promise<string> {
    const { FolderError, pathInProject } = await import('./files/local/folder.js');
    const cwd = process.cwd();
    const place = await pathInProject(target, cwd).catch((error: unknown) => {
      throw error instanceof FolderError ? new UsageError(error.message) : error;
    });
    return path.relative(await realpath(cwd), place) || '.';
  }

  /**
   * The work on several files, one after the other. What is done is in `report` at once. A file that fails is told and
   * the others go on; a failure that is not the file's own ends the command, after it is told what was not tried.
   */
  protected async eachFile<T>(
    files: readonly string[],
    report: FileReport<T>,
    work: (file: string, progress: Progress) => Promise<T>,
  ): Promise<void> {
    const { endsCommand } = await import('./files/file-end.js');
    const deferred: Refused[] | undefined = files.length > 1 ? [] : undefined;
    for (const [index, file] of files.entries()) {
      const progress: Progress = { sent: 0 };
      this.currentFile = file;
      try {
        report.added.push(await work(file, progress));
      } catch (error) {
        const failed = await this.failedFile(error, file, progress, deferred);
        report.failed = [...(report.failed ?? []), failed];
        if (!endsCommand(error)) continue;
        const { file: _file, sent: _sent, changed: _changed, notSet: _notSet, ...problem } = failed;
        report.notTried = files.slice(index + 1);
        await this.sayHints(deferred);
        this.sayNotTried(report);
        throw new EndedCommand(problem);
      }
    }
    await this.sayHints(deferred);
  }

  /** The next steps for these refusals, together. */
  protected async sayHints(refused: readonly Refused[] = []): Promise<void> {
    if (this.client === null || refused.length === 0) return;
    const { refusalHints } = await import('./asset-refusal.js');
    for (const hint of await refusalHints(this.client, refused)) this.say(hint);
  }

  protected sayNotTried({ notTried = [] }: { notTried?: string[] }): void {
    if (notTried.length > 0) this.say(`${notTried.length} more file(s) not tried.`);
  }

  /** Says why a file failed, and what was done of it all the same. */
  private async failedFile(
    error: unknown,
    file: string,
    progress: Progress,
    deferred: Refused[] | undefined,
  ): Promise<FailedFile> {
    const { sent, changed, notSet = [] } = progress;
    const problem = await this.sayFailure(error, file, deferred);
    if (sent > 0) this.say(`${file}: ${sent} bytes sent.`);
    if (changed !== undefined) {
      const { addedLine } = await import('./render/media.js');
      this.say(`This much is saved: ${addedLine(changed)}.`);
    }
    const failed: FailedFile = { file, ...problemOf(problem, error), sent };
    const isPartial = changed !== undefined || failed.outcome !== undefined;
    if (!isPartial || notSet.length === 0) return { ...failed, ...(changed === undefined ? {} : { changed }) };
    this.say(`Not set, or not known to be: ${notSet.join(', ')}.`);
    return { ...failed, ...(changed === undefined ? {} : { changed }), notSet };
  }

  private async namedTarget(server: string | undefined): Promise<Target> {
    const { ServerAddressError, resolveTarget } = await import('./remote/servers.js');
    const { isLocalProject, notLinked } = await import('./project-folder.js');
    try {
      const target = resolveTarget({ server });
      if (isLocalProject(target)) throw new UsageError(notLinked((this.id ?? '').replaceAll(':', ' '), target));
      if (target === null) throw new UsageError(NO_SERVER);
      return target;
    } catch (error) {
      throw error instanceof ServerAddressError ? new UsageError(error.message) : error;
    }
  }

  /** On stderr as it is (a wrap would break paths and flags), also with --json, whose answer is on stdout. */
  protected say(line: string): void {
    this.display?.clear();
    process.stderr.write(`${harmless(line)}\n`);
  }

  log(message?: string, ...args: unknown[]): void {
    this.display?.clear();
    super.log(message === undefined ? message : harmless(message), ...args);
  }

  // oclif prints the answer of --json after this.
  protected async finally(error: Error | undefined): Promise<unknown> {
    this.display?.clear();
    return super.finally(error);
  }

  protected async catch(error: Error & { exitCode?: number }): Promise<unknown> {
    if (error instanceof UsageError) return this.refuse(error.message, 2);
    if (error instanceof Errors.CLIError) {
      const isEnd = error instanceof Errors.ExitError;
      if (isEnd || !this.jsonEnabled()) return super.catch(error);
      return this.refuse(error.message.replace(HELP_ADVICE, ''), error.oclif.exit ?? 2);
    }
    const isSaid = error instanceof EndedCommand;
    const problem = isSaid ? error.problem : problemOf(await this.sayFailure(error, this.currentFile), error);
    this.sayDebugHint();
    if (this.jsonEnabled()) this.logJson({ ...this.report, error: problem });
    return this.exit(1);
  }

  /** Ends a command line that is refused. With --json too, whose answer says why and nothing else. */
  private refuse(problem: string, exit: number): never {
    this.say(problem);
    if (this.jsonEnabled()) this.logJson({ error: { problem, code: REFUSED_LINE } });
    return this.exit(exit);
  }

  /**
   * Says why the command, or the work on `file`, failed and the next step; answers the line of the reason. `deferred`
   * collects the refusals whose next step is said once for all files.
   */
  protected async sayFailure(error: unknown, file: string | undefined, deferred?: Refused[]): Promise<string> {
    const { failureLines } = await import('./asset-refusal.js');
    const [first = '', ...hints] = await failureLines(this.client, error, file, deferred);
    for (const line of [`Error: ${first}`, ...hints]) this.say(line);
    if (isDebug()) this.say(String((error as Error).stack ?? error));
    return first;
  }

  protected sayDebugHint(): void {
    if (!isDebug()) this.say('Run again with --debug for details.');
  }
}

const isDebug = (): boolean => process.argv.includes('--debug');

async function linkedSite(): Promise<string | null> {
  const { readConnection } = await import('./remote/connection.js');
  return readConnection(process.cwd())?.site || null;
}

async function tokenOf(origin: string): Promise<string> {
  const { tokenFor } = await import('./remote/session.js');
  const { signInMoved } = await import('./remote/servers.js');
  const token = tokenFor(origin);
  if (token !== null) return token;
  const notSignedIn = `This computer is not signed in to ${origin}: run \`${C} login ${origin}\`.`;
  throw new UsageError(signInMoved(origin) ?? notSignedIn);
}
