// `foliwake asset fetch [folder]` (file-layer §6.3): the bytes of every pointer of the folder (or one `--file`) into
// the user's cache, checked by SHA-256; with --beside also written beside the pointer (and ignored in git).
import { Args, Flags } from '@oclif/core';

import { AssetCommand } from '../../asset-command.js';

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
    const { fetchAssets } = await import('../../files/asset-fetch.js');
    const folder = await this.assetPath(args.folder);
    const only = flags.file === undefined ? undefined : await this.pointedFile(flags.file);
    const onFile = (file: string) => {
      this.currentFile = file;
    };
    const options = { beside: flags.beside ?? false, only, onFile };
    const report = await fetchAssets(await this.filesClient(flags), folder, options);
    this.transfersDone();
    for (const one of report.fetched) {
      const how = one.downloaded ? 'downloaded' : 'already cached';
      this.log(`${one.path}: ${how}${one.beside ? ', written beside its pointer' : ''}`);
    }
    const problems = [...report.problems];
    for (const problem of problems) this.say(problem);
    for (const { path, error } of report.failed) problems.push(await this.sayFailure(error, path));
    if (report.failed.length > 0) this.sayDebugHint();
    if (problems.length > 0) process.exitCode = 1;
    return { fetched: report.fetched, problems };
  }

  /** The file itself may not be there yet, so its place is that of its pointer. */
  private async pointedFile(file: string): Promise<string> {
    const { pointedPathOf, pointerPathOf } = await import('../../files/data-paths.js');
    return pointedPathOf(await this.assetPath(pointerPathOf(file)));
  }
}
