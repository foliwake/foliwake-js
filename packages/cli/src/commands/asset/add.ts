// `foliwake asset add <file>…` (file-layer §6.3): each file is read and hashed, uploaded unless the site's store has
// it, and only then is `<file>.ptr` written beside it (and the file ignored in git). An interrupted add leaves no
// pointer to a blob the store does not hold. A picture goes into the site's media catalog instead, under a name, and
// nothing is written here (media/add-picture.ts).
import path from 'node:path';

import { Flags } from '@oclif/core';

import { AssetCommand, UsageError } from '../../asset-command.js';
import type { FileReport } from '../../asset-report.js';
import { NEEDS_ENGINE, localFlag } from '../../core-flags.js';
import type { AddedAsset } from '../../files/assets.js';
import type { FilesClient } from '../../files/files-http.js';
import type { Tally } from '../../files/upload.js';
import { localRuntime } from '../../local-runtime.js';
import { type NamedTarget, addCommand } from '../../media/add-command.js';
import type { AddedPicture, PictureTexts, TextName } from '../../media/add-picture.js';
import { itemPathOf, pictureFormatOf } from '../../media/names.js';

const CONTENT = 'content';

/** The flags that say something of a picture only. */
const PICTURE_FLAGS = ['as', 'title', 'alt', 'tag', 'update', 'all-pages', 'allow-duplicate'] as const;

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

/** Refuses pictures whose paths give one name: each would become a version of the same item. */
function refuseOneName(files: readonly string[]): void {
  const byName = new Map<string, string>();
  for (const file of new Set(files)) {
    const name = pictureFormatOf(file) === null ? null : itemPathOf(path.relative(CONTENT, file));
    if (name === null) continue;
    const other = byName.get(name);
    if (other !== undefined) {
      throw new UsageError(`${other} and ${file} would both be "${name}"; add them one by one with --as <name>.`);
    }
    byName.set(name, file);
  }
}

const TEXT_NAMES: Record<TextName, string> = { title: 'title', alt: 'alt text', tags: 'tags' };

/** Says which words given for a picture that is there already were not set, and the command that sets them. */
function notSetLines({ file, path: name, notSet = [] }: AddedPicture, texts: PictureTexts, target: NamedTarget) {
  if (notSet.length === 0) return [];
  const words = Object.fromEntries(notSet.map((each) => [each, texts[each]]));
  const what = notSet.map((each) => TEXT_NAMES[each]).join(', ');
  const told = `${file}: not changed: ${what}. The picture is in the catalog already, and its words change only with`;
  const command = addCommand(file, name, target, words);
  if (command === null) return [`${told} --update. Run the same command again with it.`];
  return [`${told} --update:`, `  ${command}`];
}

export default class AssetAdd extends AssetCommand {
  static summary = 'Put pictures into the media catalog; upload data files and put a pointer (<file>.ptr) beside each';

  static description =
    'A picture (jpg, png, webp, gif or avif, still) becomes an item of the media catalog, named by its path below ' +
    'content/ without the extension, or by --as; nothing is written in the project. The same picture again changes ' +
    'nothing, its words only with --update; another one under a name that is there needs --update and becomes its ' +
    'new version. When several pages show the picture, they are named, and a terminal asks before all of them ' +
    'change; without a terminal --all-pages is needed. A file outside this folder is refused, but for a picture in ' +
    'the drafts folder of the project. For a data file, a pointer stands for a large file in a ' +
    'source: commit the pointer, not the file. ' +
    'The file is always read and hashed again; the pointer is written only after the server said the file is ' +
    'stored. An interrupted upload goes on from the part the server has when the command runs again.';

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
    tag: Flags.string({ description: 'a tag (may be given several times)', multiple: true, multipleNonGreedy: true }),
    update: Flags.boolean({ description: 'where the name shows another picture: add this one as its new version' }),
    'all-pages': Flags.boolean({
      description: 'with --update: also when several pages show the picture; all of them get the new one',
      dependsOn: ['update'],
    }),
    'allow-duplicate': Flags.boolean({ description: 'a second item over a picture that is in the catalog already' }),
    config: localFlag(
      'config',
      'project configuration whose drafts folder may have the picture (default: $FOLIWAKE_CONFIG, else ' +
        './foliwake.config.json)',
      'a local project configuration',
    ),
  };

  async run(): Promise<unknown> {
    const { argv, flags } = await this.parse(AssetAdd);
    const files = argv as string[];
    if (files.length === 0) throw new UsageError('Name the files to add: `asset add <file>…`.');
    if (flags.config !== undefined && localRuntime() === null) throw new UsageError(`--config ${NEEDS_ENGINE}`);
    const given = PICTURE_FLAGS.filter((name) => flags[name] !== undefined && flags[name] !== false);
    const other = files.find((file) => pictureFormatOf(file) === null);
    if (given.length > 0 && other !== undefined)
      throw new UsageError(`--${given[0]} is for pictures; ${other} is none.`);
    if (flags.as !== undefined && files.length > 1)
      throw new UsageError('--as names one picture; add them one by one.');
    const paths: string[] = [];
    for (const file of files) paths.push(await this.pathOf(file, flags));
    if (flags.as === undefined) refuseOneName(paths);
    const client = await this.filesClient(flags);
    const { title, alt, tag: tags, update, 'allow-duplicate': allowDuplicate } = flags;
    const options = { title, alt, tags, update, allowDuplicate };
    const report: FileReport<AddedAsset | AddedPicture> = { added: [] };
    this.report = report;
    await this.eachFile(paths, report, async (file, progress) => {
      const format = pictureFormatOf(file);
      if (format === null) return this.add(client, file, progress);
      const how = { name: nameOf(file, flags.as), options, allPages: flags['all-pages'] ?? false, progress };
      const added = await this.addPicture(client, { file, format }, how);
      const { server, site, config } = flags;
      for (const line of notSetLines(added, options, { server, site, config })) this.say(line);
      return added;
    });
    this.transfersDone();
    if (report.failed === undefined) return report;
    this.sayDebugHint();
    process.exitCode = 1;
    return report;
  }

  /** The path of a file in this folder, or of a picture in the drafts folder of the chosen project; else refused. */
  private async pathOf(file: string, { config, site }: NamedTarget): Promise<string> {
    try {
      return await this.assetPath(file);
    } catch (error) {
      const isRefused = error instanceof UsageError && pictureFormatOf(file) !== null;
      const draft = isRefused ? await this.draftPath(file, { config, site }) : null;
      if (draft === null) throw error;
      return draft;
    }
  }

  private async draftPath(file: string, { config, site }: NamedTarget): Promise<string | null> {
    const { DraftsUnknown, draftAt, projectDrafts } = await import('../../media/project-drafts.js');
    const { readConnection } = await import('../../remote/connection.js');
    const here = process.cwd();
    try {
      const { drafts } = await projectDrafts({ config, site: site ?? readConnection(here)?.site });
      const draft = await draftAt(drafts, file);
      return draft === null ? null : path.relative(here, draft);
    } catch (error) {
      if (!(error instanceof DraftsUnknown)) throw error;
      throw new UsageError(`${file} is not in this folder. ${error.message}`);
    }
  }

  private async add(client: FilesClient, file: string, tally: Tally): Promise<AddedAsset> {
    const { addAsset, addableFormat } = await import('../../files/assets.js');
    const isCheckedWhole = addableFormat(file).validate === 'stream';
    if (isCheckedWhole) this.say(`${file}: not checked on this computer; the server checks the whole file.`);
    const one = await addAsset(client, file, tally);
    const sent = one.sent === 0 ? 'already stored' : `${one.sent} bytes sent`;
    this.log(`${one.pointer}: ${one.sha256.slice(0, 12)}… (${one.bytes} bytes; ${sent})`);
    return one;
  }
}
