// `foliwake asset fetch [folder]` (file-layer §6.3): the bytes of every pointer of the folder (or one `--file`) into
// the user's cache, checked by SHA-256; with --beside also written beside the pointer (and ignored in git).
import { Args, Flags } from '@oclif/core';

import { AssetCommand } from '../../asset-command.js';
import type { AssetFetch as Fetched, FetchedAsset } from '../../files/asset-fetch.js';

/** The answer of --json, filled as the command works. */
interface FetchReport {
  fetched: FetchedAsset[];
  problems: string[];
  notTried?: string[];
}

export default class AssetFetch extends AssetCommand {
  static summary = "Download the files a folder's pointers stand for into the local cache";

  static examples = ['<%= config.bin %> asset fetch', '<%= config.bin %> asset fetch --file content/a.mp3 --beside'];

  static args = { folder: Args.string({ description: 'the content folder', default: 'content' }) };

  static flags = {
    ...AssetCommand.targetFlags,
    file: Flags.string({ description: 'only the pointer of this file (the path without .ptr)' }),
    beside: Flags.boolean({ description: 'also write each file beside its pointer (never over an existing file)' }),
  };

  async run(): Promise<unknown> {
    const { args, flags } = await this.parse(AssetFetch);
    const { emptyFetch, fetchAssets } = await import('../../files/asset-fetch.js');
    const folder = await this.assetPath(args.folder);
    const only = flags.file === undefined ? undefined : await this.pointedFile(flags.file);
    const onFile = (file: string) => {
      this.currentFile = file;
    };
    const options = { beside: flags.beside ?? false, only, onFile };
    const client = await this.filesClient(flags);
    const work = emptyFetch();
    const report: FetchReport = { fetched: work.fetched, problems: work.problems };
    this.report = report;
    try {
      await fetchAssets(client, folder, options, work);
    } finally {
      await this.sayFetched(work, report);
    }
    if (work.failed.length > 0) this.sayDebugHint();
    if (report.problems.length > 0) process.exitCode = 1;
    return report;
  }

  /** What was fetched and what was not, also before an error that ends the command. */
  private async sayFetched(work: Fetched, report: FetchReport): Promise<void> {
    this.transfersDone();
    for (const one of work.fetched) {
      const how = one.downloaded ? 'downloaded' : 'already cached';
      this.log(`${one.path}: ${how}${one.beside ? ', written beside its pointer' : ''}`);
    }
    for (const problem of [...report.problems]) this.say(problem);
    for (const { path, error } of work.failed) report.problems.push(await this.sayFailure(error, path));
    if (work.notTried !== undefined) report.notTried = work.notTried;
    this.sayNotTried(report);
  }

  /** The file itself may not be there yet, so its place is that of its pointer. */
  private async pointedFile(file: string): Promise<string> {
    const { pointedPathOf, pointerPathOf } = await import('../../files/data-paths.js');
    return pointedPathOf(await this.assetPath(pointerPathOf(file)));
  }
}
