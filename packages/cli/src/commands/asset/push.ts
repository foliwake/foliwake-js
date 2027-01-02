// `foliwake asset push [folder]` (file-layer §6.3, §8.4): every data file over the pointer threshold and every
// pointer whose blob is missing is uploaded from its local copy; then a pointer is written beside each large file.
// Hashes come from the hash cache unless --verify (files/local/hash-cache.ts). With --images every picture of the
// folder becomes an item of the media catalog, named by its path (media/push-pictures.ts).
import { Args, Flags } from '@oclif/core';

import { AssetCommand } from '../../asset-command.js';
import type { FileReport } from '../../asset-report.js';
import type { AssetPush as Pushed } from '../../files/asset-push.js';
import type { AssetOutcome } from '../../files/ensure-blobs.js';
import type { FilesClient } from '../../files/files-http.js';
import type { Refused } from '../../setting-hint.js';
import type { AddOptions, AddedItem } from '../../media/add-item.js';
import type { FileProblem } from '../../media/preflight.js';
import type { PicturePlan } from '../../media/push-pictures.js';

/** The answer of --json, filled as the command works. */
interface PushReport extends Pushed {
  hashed: number;
  pictures?: FileReport<AddedItem> & { problems: string[] };
}

const refusedOf = (outcomes: readonly AssetOutcome[]): Refused[] =>
  outcomes.flatMap(({ blob, code }) => (code === undefined ? [] : [{ code, file: blob.path }]));

export default class AssetPush extends AssetCommand {
  static summary = 'Upload the large files and the missing pointed files of a folder; write their pointers';

  static description =
    'Data files larger than --assets-over (256 KiB by default) go by pointer. A file whose size, timestamps and ' +
    'inode are unchanged since it was hashed is not hashed again; --verify hashes every file. A pointer file is ' +
    'written only from bytes read again at that moment, and an upload reads what it sends: both are counted apart. ' +
    'With --images each picture of the folder also becomes an item of the media catalog, named by its path in the ' +
    'folder without the extension; a picture that is there already changes nothing, but is sent ' +
    'again when the server has lost its file. The pictures are looked at here first: each that cannot be sent is named, ' +
    'an SVG with the line that is in the way, and the others go on.';

  static examples = [
    '<%= config.bin %> asset push',
    '<%= config.bin %> asset push content --verify',
    '<%= config.bin %> asset push --images',
  ];

  static args = { folder: Args.string({ description: 'the content folder', default: 'content' }) };

  static flags = {
    ...AssetCommand.targetFlags,
    verify: Flags.boolean({ description: 'read and hash every file; trust no cached hash' }),
    images: Flags.boolean({ description: 'also put the pictures of the folder into the media catalog' }),
    update: Flags.boolean({
      description: 'with --images: a changed picture becomes the new version of its item',
      dependsOn: ['images'],
    }),
    'all-pages': Flags.boolean({
      description: 'with --update: also pictures that several pages show; all of them get the new one',
      dependsOn: ['update'],
    }),
    'allow-duplicate': Flags.boolean({
      description: 'with --images: a picture that another item shows gets an item of its own',
      dependsOn: ['images'],
    }),
    'assets-over': Flags.integer({ description: 'files larger than this many bytes go by pointer', min: 1 }),
  };

  async run(): Promise<unknown> {
    const { args, flags } = await this.parse(AssetPush);
    const { hashCacheTrusted, openHashCache } = await import('../../files/local/hash-cache.js');
    const { emptyPush, pushAssets } = await import('../../files/asset-push.js');
    const { isStored } = await import('../../files/ensure-blobs.js');
    const folder = await this.assetPath(args.folder);
    const client = await this.filesClient(flags);
    const where = { folder: `${folder}/`, site: client.site };
    const cache = await openHashCache({ trust: hashCacheTrusted(process.env, flags.verify ?? false) });
    const options = { cache, thresholdBytes: flags['assets-over'] };
    const report: PushReport = { ...emptyPush(), hashed: 0 };
    this.report = report;
    const settled = () => {
      report.hashed = cache.bytesRead();
      this.transfersDone();
      return cache.save();
    };
    try {
      await pushAssets(client, folder, options, report).finally(settled);
    } catch (error) {
      await this.sayEnded(report, flags.images ?? false, where);
      throw error;
    }
    await this.sayProblems(report, where);
    await this.sayHints(refusedOf(report.outcomes));
    this.sayPushed(report);
    const isWhole = report.outcomes.every(isStored) && report.problems.length === 0;
    if (!isWhole) process.exitCode = 1;
    if (!flags.images) return report;
    const adding = { update: flags.update, allowDuplicate: flags['allow-duplicate'] };
    await this.pushPictures(client, folder, report, adding, flags['all-pages'] ?? false);
    return report;
  }

  /** What was done before an error that ends the command; the reason follows. */
  private async sayEnded(
    report: PushReport,
    wantsImages: boolean,
    where: { folder: string; site: string },
  ): Promise<void> {
    if (report.outcomes.length > 0) {
      await this.sayProblems(report, where);
      this.sayPushed(report);
    }
    this.sayNotTried(report);
    if (wantsImages) this.say('No picture was tried.');
  }

  private sayPushed({ outcomes, written, sent, hashed, reread }: PushReport): void {
    for (const pointer of written) this.log(`wrote ${pointer}`);
    const stored = outcomes.filter(({ state }) => state === 'present' || state === 'uploaded');
    const counts = `${stored.length} of ${outcomes.length} file(s) stored`;
    const reads = `${hashed} bytes hashed, ${reread} read again before writing pointers`;
    this.log(`${counts}; ${sent} bytes uploaded (read to send them); ${reads}.`);
  }

  private async pushPictures(
    client: FilesClient,
    folder: string,
    push: PushReport,
    options: AddOptions,
    allPages: boolean,
  ): Promise<void> {
    const { folderFiles } = await import('../../files/local/folder.js');
    const { planPictures } = await import('../../media/push-pictures.js');
    const plan = planPictures(await folderFiles(folder));
    const { pictures, problems } = await this.withoutRefused(client, plan);
    const report: NonNullable<PushReport['pictures']> = { added: [], failed: [], problems };
    push.pictures = report;
    for (const problem of problems) this.say(problem);
    const byPath = new Map(pictures.map((picture) => [picture.file.path, picture]));
    await this.eachFile([...byPath.keys()], report, async (path, progress) => {
      const { file, format, name } = byPath.get(path)!;
      const how = { name, options, allPages, progress, quiet: true };
      return this.addItem(client, { file: path, source: file.absolute, format: { ext: format } }, how);
    }).finally(() => this.log(`${report.added.length} of ${plan.pictures.length} picture(s) in the media catalog.`));
    this.transfersDone();
    if (report.failed!.length + problems.length > 0) process.exitCode = 1;
  }

  /** The plan without the pictures that cannot be sent, as it is known before the first: each is a problem. */
  private async withoutRefused(client: FilesClient, { pictures, problems }: PicturePlan): Promise<PicturePlan> {
    const { filesOfOneItem, problemsHere, unknownFormatOf } = await import('../../media/preflight.js');
    const { problemLine } = await import('../../files/file-end.js');
    const sources = pictures.map(({ file, format: ext, name }) => {
      return { file: file.path, source: file.absolute, format: { ext }, name };
    });
    const without = (found: readonly FileProblem[]) => {
      const files = new Set(found.map(({ file }) => file));
      return ({ file }: { file: string }) => !files.has(file);
    };
    const here = await problemsHere(sources);
    const readable = sources.filter(without(here));
    const catalog = await this.catalogOf(client);
    const shared = await filesOfOneItem(catalog, readable);
    const sound = readable.filter(without(shared));
    const unknown = await unknownFormatOf(catalog, sound);
    const known = sound.filter(({ format }) => format.ext !== unknown?.format.ext);
    const left = `${sound.length - known.length} .${unknown?.format.ext} file(s) not sent: ${unknown?.why}`;
    const isKnown = new Set(known.map(({ file }) => file));
    const told = [...here, ...shared].map(({ file, error }) => problemLine(file, error));
    return {
      pictures: pictures.filter(({ file }) => isKnown.has(file.path)),
      problems: [...problems, ...told, ...(unknown === null ? [] : [left])],
    };
  }

  private async sayProblems(pushed: Pushed, { folder, site }: { folder: string; site: string }): Promise<void> {
    const { leftOutLine } = await import('../../files/site-kinds.js');
    for (const each of pushed.leftOut) this.say(leftOutLine(folder, site, each));
    const { isStored, outcomeLine } = await import('../../files/ensure-blobs.js');
    const failed = pushed.outcomes.filter((outcome) => !isStored(outcome));
    for (const line of [...failed.map(outcomeLine), ...pushed.problems]) this.say(line);
  }
}
