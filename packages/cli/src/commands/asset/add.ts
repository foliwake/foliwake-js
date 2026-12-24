// `foliwake asset add <file>…` (file-layer §6.3): each file is read and hashed, uploaded unless the site's store has
// it, and only then is `<file>.ptr` written beside it (and the file ignored in git). An interrupted add leaves no
// pointer to a blob the store does not hold. A picture goes into the site's media catalog instead, under a name, and
// nothing is written here (media/add-picture.ts).
import path from 'node:path';

import { Flags } from '@oclif/core';

import { AssetCommand, UsageError } from '../../asset-command.js';
import type { AddedAsset } from '../../files/assets.js';
import type { FilesClient } from '../../files/files-http.js';
import type { Tally } from '../../files/upload.js';
import type { AddOptions, AddedPicture } from '../../media/add-picture.js';
import { itemPathOf, pictureFormatOf } from '../../media/names.js';
import { addedLine } from '../../render/media.js';

/** A file that was not added; the others go on. */
interface FailedAdd {
  file: string;
  problem: string;
  /** The bytes sent before it failed. */
  sent: number;
}

const CONTENT = 'content';

/** The flags that say something of a picture only. */
const PICTURE_FLAGS = ['as', 'title', 'alt', 'tag', 'update', 'allow-duplicate'] as const;

/** The name of a picture: the one given, else its path below content/. */
function nameOf(file: string, given: string | undefined): string {
  if (given !== undefined) return given;
  const relative = path.relative(CONTENT, file);
  const isInside = relative !== '' && relative.split(path.sep)[0] !== '..';
  const name = isInside ? itemPathOf(relative) : null;
  if (name !== null) return name;
  const why = isInside ? 'its path gives no name' : `it is not below ${CONTENT}/`;
  throw new Error(`${file}: ${why}; name the picture with --as <name>.`);
}

export default class AssetAdd extends AssetCommand {
  static summary = 'Put pictures into the media catalog; upload data files and put a pointer (<file>.ptr) beside each';

  static description =
    'A picture (jpg, png, webp, gif or avif, still) becomes an item of the media catalog, named by its path below ' +
    'content/ without the extension, or by --as; nothing is written in the project. The same picture again changes ' +
    'nothing; another one under a name that is there needs --update and becomes its new version. For a data file, a ' +
    'pointer stands for a large file in a source: commit the pointer, not the file. The file is always read and ' +
    'hashed again; the pointer is written only after the server said the file is stored. An interrupted upload ' +
    'goes on from the part the server has when the command runs again.';

  static examples = [
    '<%= config.bin %> asset add left-arm.png --as signs/left-arm --alt "A driver signals a left turn"',
    '<%= config.bin %> asset add content/maps/basemap.mp3',
  ];

  static strict = false;

  static flags = {
    ...AssetCommand.targetFlags,
    as: Flags.string({ description: 'the name of the picture in the catalog, for example signs/left-arm' }),
    title: Flags.string({ description: 'its title (default: the last part of its name)' }),
    alt: Flags.string({ description: 'what the picture shows, for people who do not see it' }),
    tag: Flags.string({ description: 'a tag (may be given several times)', multiple: true }),
    update: Flags.boolean({ description: 'where the name shows another picture: add this one as its new version' }),
    'allow-duplicate': Flags.boolean({ description: 'a second item over a picture that is in the catalog already' }),
  };

  async run(): Promise<unknown> {
    const { argv, flags } = await this.parse(AssetAdd);
    const files = argv as string[];
    if (files.length === 0) throw new UsageError('Name the files to add: `asset add <file>…`.');
    const given = PICTURE_FLAGS.filter((name) => flags[name] !== undefined && flags[name] !== false);
    const other = files.find((file) => pictureFormatOf(file) === null);
    if (given.length > 0 && other !== undefined)
      throw new UsageError(`--${given[0]} is for pictures; ${other} is none.`);
    if (flags.as !== undefined && files.length > 1)
      throw new UsageError('--as names one picture; add them one by one.');
    const paths: string[] = [];
    for (const file of files) paths.push(await this.assetPath(file));
    const client = await this.filesClient(flags);
    const { title, alt, tag: tags, update, 'allow-duplicate': allowDuplicate } = flags;
    const picture = { as: flags.as, options: { title, alt, tags, update, allowDuplicate } };
    const added: (AddedAsset | AddedPicture)[] = [];
    const failed: FailedAdd[] = [];
    for (const file of paths) {
      const tally = { sent: 0 };
      try {
        const format = pictureFormatOf(file);
        if (format === null) added.push(await this.add(client, file, tally));
        else added.push(await this.addPicture(client, { file, format }, picture));
      } catch (error) {
        failed.push(await this.failedAdd(error, file, tally));
      }
    }
    this.transfersDone();
    if (failed.length === 0) return { added };
    this.sayDebugHint();
    process.exitCode = 1;
    return { added, failed };
  }

  /** One file failed and the others go on; throws what ends the command. */
  private async failedAdd(error: unknown, file: string, { sent }: Tally): Promise<FailedAdd> {
    const { endsCommand } = await import('../../files/file-end.js');
    if (endsCommand(error)) throw error;
    const problem = await this.sayFailure(error, file);
    if (sent > 0) this.say(`${file}: ${sent} bytes sent.`);
    return { file, problem, sent };
  }

  private async addPicture(
    client: FilesClient,
    picture: { file: string; format: string },
    { as, options }: { as: string | undefined; options: AddOptions },
  ): Promise<AddedPicture> {
    const { addPicture } = await import('../../media/add-picture.js');
    this.currentFile = picture.file;
    const one = await addPicture(await this.catalogOf(client), picture, nameOf(picture.file, as), options);
    this.log(addedLine(one));
    this.log(`  ${one.reference}`);
    return one;
  }

  private async add(client: FilesClient, file: string, tally: Tally): Promise<AddedAsset> {
    const { addAsset, addableFormat } = await import('../../files/assets.js');
    this.currentFile = file;
    const isCheckedWhole = addableFormat(file).validate === 'stream';
    if (isCheckedWhole) this.say(`${file}: not checked on this computer; the server checks the whole file.`);
    const one = await addAsset(client, file, tally);
    const sent = one.sent === 0 ? 'already stored' : `${one.sent} bytes sent`;
    this.log(`${one.pointer}: ${one.sha256.slice(0, 12)}… (${one.bytes} bytes; ${sent})`);
    return one;
  }
}
