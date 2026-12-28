// `foliwake asset fetch [folder]` (file-layer §6.3): the bytes of every pointer of the folder (or one `--file`) into
// the user's cache, checked by SHA-256; with --beside also written beside the pointer (and ignored in git). With
// --item: the file of one item of the media catalog, in the cache and as a new file here (media/fetch-item.ts).
import path from 'node:path';

import { Args, Flags } from '@oclif/core';

import { AssetCommand, type AssetTargetFlags, UsageError } from '../../asset-command.js';
import type { AssetFetch as Fetched, FetchedAsset } from '../../files/asset-fetch.js';
import type { FetchedItem } from '../../media/fetch-item.js';

/** The answer of --json, filled as the command works. */
interface FetchReport {
  fetched: FetchedAsset[];
  problems: string[];
  notTried?: string[];
}

export default class AssetFetch extends AssetCommand {
  static summary =
    "Download the files a folder's pointers stand for into the local cache, or the file of a media catalog item";

  static examples = [
    '<%= config.bin %> asset fetch',
    '<%= config.bin %> asset fetch --file content/a.mp3 --beside',
    '<%= config.bin %> asset fetch --item manuals/engine',
  ];

  static args = { folder: Args.string({ description: 'the content folder', default: 'content' }) };

  static flags = {
    ...AssetCommand.targetFlags,
    file: Flags.string({ description: 'only the pointer of this file (the path without .ptr)' }),
    beside: Flags.boolean({ description: 'also write each file beside its pointer (never over an existing file)' }),
    item: Flags.string({
      description:
        'instead: the current file of this item of the media catalog, into the cache and into the folder you are in',
      exclusive: ['file', 'beside'],
    }),
    to: Flags.string({
      description:
        'with --item: the new file, inside this folder (default: the last part of its name, with its extension)',
      dependsOn: ['item'],
    }),
  };

  async run(): Promise<unknown> {
    const { args, flags, raw } = await this.parse(AssetFetch);
    if (flags.item !== undefined) {
      if (raw.some(({ type }) => type === 'arg')) throw new UsageError('--item is of no folder: leave it out.');
      return this.fetchItem(flags, flags.item);
    }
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

  private async fetchItem(flags: AssetTargetFlags & { to?: string | undefined }, name: string): Promise<FetchedItem> {
    const { fetchItem } = await import('../../media/fetch-item.js');
    const { sizeText } = await import('../../files/transfer-text.js');
    const to = flags.to === undefined ? undefined : await this.newPlace(flags.to);
    const catalog = await this.catalog(flags);
    const fetched = await fetchItem(catalog, name, to).finally(() => this.transfersDone());
    const { item, version, file, bytes, written } = fetched;
    this.log(`${file}: version ${version} of ${item}, ${sizeText(bytes)}${written ? '' : ', was here already'}`);
    return fetched;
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

  /** The place of a file that is not there yet: its folder is where it really is, like every path of a command. */
  private async newPlace(file: string): Promise<string> {
    return path.join(await this.assetPath(path.dirname(file)), path.basename(file));
  }

  /** The file itself may not be there yet, so its place is that of its pointer. */
  private async pointedFile(file: string): Promise<string> {
    const { pointedPathOf, pointerPathOf } = await import('../../files/data-paths.js');
    return pointedPathOf(await this.assetPath(pointerPathOf(file)));
  }
}
