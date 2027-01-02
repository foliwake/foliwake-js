// `foliwake asset add <file>…` (file-layer §6.3): each file is read and hashed, uploaded unless the site's store has
// it, and only then is `<file>.ptr` written beside it (and the file ignored in git). An interrupted add leaves no
// pointer to a blob the store does not hold. A picture, and any file that --as names, goes into the site's media
// catalog instead, and nothing is written here (media/add-item.ts); a folder stands for its pictures
// (media/add-folder.ts).
import { statSync } from 'node:fs';
import path from 'node:path';

import { Flags } from '@oclif/core';

import { AssetCommand, UsageError } from '../../asset-command.js';
import { type FailedFile, type FileReport, problemOf } from '../../asset-report.js';
import { NEEDS_ENGINE, localFlag } from '../../core-flags.js';
import type { AddedAsset } from '../../files/assets.js';
import type { FilesClient } from '../../files/files-http.js';
import type { Tally } from '../../files/upload.js';
import { localRuntime } from '../../local-runtime.js';
import { type NamedTarget, addCommand } from '../../media/add-command.js';
import type { AddedItem, ItemTexts, TextName } from '../../media/add-item.js';
import { dataExtOf, isDownload, itemFormatOf, kindOf, nounOf } from '../../media/item-kinds.js';
import { isItemPath, itemPathOf, pictureFormatOf } from '../../media/names.js';

const CONTENT = 'content';

/** The flags that say something of an item only. */
const ITEM_FLAGS = ['title', 'alt', 'tag', 'update', 'all-pages', 'allow-duplicate'] as const;

const isPicture = (file: string): boolean => pictureFormatOf(file) !== null;

/** A file of a type that no page shows and no source reads: it has no name of its own, and no pointer. */
const needsName = (file: string): string =>
  `${file} is not a data file of a kind Foliwake knows. Add it with --as <name> to keep it in the media catalog, ` +
  'only to be downloaded.';

/** A file of the command, and the name it is to get; null: it has none, or cannot have one. */
interface ToAdd {
  file: string;
  name: string | null;
}

/** The path of a file or folder below content/, '' for that folder itself; null: it is not there. */
function belowContent(place: string): string | null {
  const relative = path.relative(CONTENT, place);
  return relative.split(path.sep)[0] === '..' ? null : relative;
}

/** The name of a picture from its path below content/. */
function nameByPath(file: string): string | null {
  const relative = belowContent(file);
  return relative === null ? null : itemPathOf(relative);
}

/** The name that a file gets as an item; throws when it has none. */
function requireName({ file, name }: ToAdd): string {
  if (name !== null) return name;
  const why = belowContent(file) === null ? `it is not below ${CONTENT}/` : 'its path gives no name';
  throw new Error(`${file}: ${why}; name the picture with --as <name>.`);
}

/** Refuses pictures whose paths give one name: each would become a version of the same item. */
function refuseOneName(adding: readonly ToAdd[]): void {
  const byName = new Map<string, string>();
  for (const { file, name } of adding) {
    if (name === null) continue;
    const other = byName.get(name);
    if (other !== undefined && other !== file) {
      throw new UsageError(`${other} and ${file} would both be "${name}"; add them one by one with --as <name>.`);
    }
    byName.set(name, file);
  }
}

/** Refuses flags that say nothing of these files: `named`, all of them become items under --as. */
function refuseFlags(files: readonly string[], given: readonly string[], named: boolean, asDownload: boolean): void {
  const data = files.find((file) => !isPicture(file));
  if (!named && data !== undefined && given.length > 0) {
    throw new UsageError(`--${given[0]} is for items of the media catalog; name ${data} with --as <name>.`);
  }
  if (given.includes('alt') && (asDownload || data !== undefined)) {
    throw new UsageError('--alt says what a picture shows; give another file a --title.');
  }
}

const isFolder = (place: string): boolean => statSync(place, { throwIfNoEntry: false })?.isDirectory() ?? false;

/** What is said of one file, and not of each picture of a folder. */
const ONE_FILE_FLAGS = ['title', 'alt', 'as-file'] as const;

const AS_DOWNLOAD =
  'To keep one as it is, unchecked and only to be downloaded, add it by itself with --as <name> --as-file.';

const TEXT_NAMES: Record<TextName, string> = { title: 'title', alt: 'alt text', tags: 'tags' };

/** Says which words given for a picture that is there already were not set, and the command that sets them. */
function notSetLines({ file, path: name, kind, notSet = [] }: AddedItem, texts: ItemTexts, target: NamedTarget) {
  if (notSet.length === 0) return [];
  const words = Object.fromEntries(notSet.map((each) => [each, texts[each]]));
  const what = notSet.map((each) => TEXT_NAMES[each]).join(', ');
  const there = `The ${nounOf(kind)} is in the catalog already`;
  const told = `${file}: not changed: ${what}. ${there}, and its words change only with`;
  const asFile = kind === 'file' && !isDownload(itemFormatOf(file)); // its type alone would not make it a download
  const command = addCommand(file, name, target, { ...words, asFile });
  if (command === null) return [`${told} --update. Run the same command again with it.`];
  return [`${told} --update:`, `  ${command}`];
}

export default class AssetAdd extends AssetCommand {
  static summary =
    'Put pictures, and any file you name, into the media catalog; upload data files and write a pointer beside each';

  static description =
    'A picture (jpg, png, webp, gif, avif or svg, still) becomes an item of the media catalog, named by its path ' +
    'below content/ without the extension, or by --as; nothing is written in the project. A folder stands for every ' +
    'picture in it, each named by its path, which begins with --as when that is given. An SVG is checked here before ' +
    'it is sent: one with a script, an animation or the address of another file is refused, with the line. When one ' +
    'of several files is refused here, all of these are named and nothing is sent. Any other file becomes an item ' +
    'when --as names it: a recording (mp3), a video (mp4) or a data file (geojson, csv, json, txt, fwix), which the ' +
    'server checks, or a file of any other type, which is only downloaded and which nobody checks. --as-file ' +
    'keeps a file of a known type as such a download too. A video needs a site that allows videos (files.allow); ' +
    'it is checked here before it is sent, and never becomes a download by itself. The same file again changes ' +
    'nothing, but is sent again when the server has lost it; its words change only with --update. Another one under ' +
    'a name that is there needs --update and becomes its new version, when it is of the same kind. When several ' +
    'pages show the picture, they are named, and a terminal asks before all of them change; without a terminal ' +
    '--all-pages is needed. A file outside this folder is refused, but for a picture in the drafts folder of the ' +
    'project. For a data file without --as, a pointer (<file>.ptr) stands for a large file in a source: commit the ' +
    'pointer, not the file. The file is always read and hashed again; the pointer is written only after the server ' +
    'said the file is stored. An interrupted upload goes on from the part the server has when the command runs ' +
    'again.';

  static examples = [
    '<%= config.bin %> asset add left-arm.png --as signs/left-arm --alt "A driver signals a left turn"',
    '<%= config.bin %> asset add drawings --as signs',
    '<%= config.bin %> asset add manual.pdf --as manuals/engine --title "Engine manual"',
    '<%= config.bin %> asset add turn.mp4 --as video/turn --title "A left turn"',
    '<%= config.bin %> asset add content/maps/basemap.mp3',
  ];

  static strict = false;

  static flags = {
    ...AssetCommand.targetFlags,
    as: Flags.string({ description: 'the name of the file in the catalog, for example signs/left-arm' }),
    'as-file': Flags.boolean({
      description: 'with --as: keep the file as it is, unchecked and only to be downloaded, whatever its type',
      dependsOn: ['as'],
    }),
    title: Flags.string({ description: 'its title (default: the last part of its name)' }),
    alt: Flags.string({ description: 'what the picture shows, for people who do not see it' }),
    tag: Flags.string({ description: 'a tag (may be given several times)', multiple: true, multipleNonGreedy: true }),
    update: Flags.boolean({ description: 'where the name shows another file: add this one as its new version' }),
    'all-pages': Flags.boolean({
      description: 'with --update: also when several pages show the picture; all of them get the new one',
      dependsOn: ['update'],
    }),
    'allow-duplicate': Flags.boolean({ description: 'a second item over a file that is in the catalog already' }),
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
    if (flags.as !== undefined && files.length > 1) throw new UsageError('--as names one file; add them one by one.');
    const asDownload = flags['as-file'] ?? false;
    const given = ITEM_FLAGS.filter((name) => flags[name] !== undefined && flags[name] !== false);
    const folders = files.filter(isFolder);
    const single = files.filter((file) => !folders.includes(file));
    refuseFlags(single, given, flags.as !== undefined, asDownload);
    const ofOne = ONE_FILE_FLAGS.find((name) => flags[name] !== undefined && flags[name] !== false);
    if (folders[0] !== undefined && ofOne !== undefined) {
      throw new UsageError(`--${ofOne} is for one file, and ${folders[0]} is a folder; add its files one by one.`);
    }
    const adding: ToAdd[] = [];
    for (const folder of folders) adding.push(...(await this.picturesIn(folder, flags.as)));
    for (const file of single) adding.push(await this.fileToAdd(file, flags));
    refuseOneName(adding);
    const client = await this.filesClient(flags);
    const { title, alt, tag: tags, update, 'allow-duplicate': allowDuplicate } = flags;
    const options = { title, alt, tags, update, allowDuplicate };
    const report: FileReport<AddedAsset | AddedItem> = { added: [] };
    this.report = report;
    if (!(await this.mayAllBeSent(client, adding, asDownload, report))) return report;
    const byFile = new Map(adding.map((each) => [each.file, each]));
    const quiet = folders.length > 0;
    await this.eachFile([...byFile.keys()], report, async (file, progress) => {
      if (flags.as === undefined && !isPicture(file)) return this.add(client, file, progress);
      const format = itemFormatOf(file, asDownload);
      if (kindOf(format) === 'video') await this.sayVideoNotes(file);
      const name = requireName(byFile.get(file)!);
      const how = { name, options, allPages: flags['all-pages'] ?? false, progress, quiet };
      const added = await this.addItem(client, { file, format }, how);
      const { server, site, config } = flags;
      for (const line of notSetLines(added, options, { server, site, config })) this.say(line);
      return added;
    });
    this.transfersDone();
    if (quiet) this.log(`${report.added.length} of ${byFile.size} file(s) in the media catalog.`);
    if (report.failed === undefined) return report;
    this.sayDebugHint();
    process.exitCode = 1;
    return report;
  }

  private async fileToAdd(file: string, flags: NamedTarget & { as?: string | undefined }): Promise<ToAdd> {
    const place = await this.pathOf(file, flags);
    return { file: place, name: flags.as ?? (isPicture(place) ? nameByPath(place) : null) };
  }

  /** The pictures of a folder; nothing of it is added when one of them cannot have a name of its own. */
  private async picturesIn(folder: string, as: string | undefined): Promise<ToAdd[]> {
    const { picturesOfFolder } = await import('../../media/add-folder.js');
    if (as !== undefined && !isItemPath(as)) {
      throw new UsageError(`--as ${as}: a name in the catalog has small letters, digits, "-" and "_" between "/".`);
    }
    const place = await this.assetPath(folder);
    const under = as ?? belowContent(place);
    if (under === null) {
      throw new UsageError(`${folder} is not below ${CONTENT}/; say where its pictures belong with --as <name>.`);
    }
    const { pictures, problems, others } = await picturesOfFolder(place, under);
    if (problems.length > 0) throw new UsageError(`${problems.join('\n')}\nNothing was sent.`);
    if (pictures.length === 0) throw new UsageError(`${folder} has no picture.`);
    if (others > 0) this.say(`${folder}: ${others} file(s) that are no pictures are left alone.`);
    return pictures.map(({ file, name }) => ({ file: file.path, name }));
  }

  /**
   * Whether the files can be sent, asked before the first of several: one that is refused here stops them all, and so
   * does a format that the server is too old for. A file alone is refused in its turn.
   */
  private async mayAllBeSent(
    client: FilesClient,
    adding: readonly ToAdd[],
    asDownload: boolean,
    report: FileReport<unknown>,
  ): Promise<boolean> {
    if (adding.length < 2) return true;
    const { refusedHere, unknownFormatOf } = await import('../../media/check-pictures.js');
    const sources = adding.map((each) => ({ ...each, format: itemFormatOf(each.file, asDownload) }));
    const failed: FailedFile[] = [];
    for (const { file, refusal } of await refusedHere(sources)) {
      failed.push({ file, ...problemOf(await this.sayFailure(refusal, file), refusal), sent: 0 });
    }
    const unknown = failed.length > 0 ? null : await unknownFormatOf(await this.catalogOf(client), sources);
    if (failed.length === 0 && unknown === null) return true;
    const isFailed = new Set(failed.map(({ file }) => file));
    report.notTried = adding.map(({ file }) => file).filter((file) => !isFailed.has(file));
    if (unknown !== null) throw new Error(`${unknown.why} Nothing was sent.`);
    report.failed = failed;
    this.say(`Nothing was sent: ${failed.length} of ${adding.length} files are refused. ${AS_DOWNLOAD}`);
    process.exitCode = 1;
    return false;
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

  /** What of a video plays late or not everywhere, before it is sent. A file that cannot be read fails in its turn. */
  private async sayVideoNotes(file: string): Promise<void> {
    const { videoNotes } = await import('../../files/video-notes.js');
    for (const note of await videoNotes(file).catch(() => [])) this.say(`Note: ${note}`);
  }

  private async add(client: FilesClient, file: string, tally: Tally): Promise<AddedAsset> {
    const ext = dataExtOf(file);
    if (ext === null) throw new Error(needsName(file));
    const { addAsset, addableFormat } = await import('../../files/assets.js');
    const { isCheckedHere } = await import('../../files/local-check.js');
    const isUnchecked = addableFormat(file).validate === 'stream' && !isCheckedHere(ext);
    if (isUnchecked) this.say(`${file}: not checked on this computer; the server checks the whole file.`);
    if (kindOf({ ext }) === 'video') await this.sayVideoNotes(file);
    const one = await addAsset(client, file, tally);
    const sent = one.sent === 0 ? 'already stored' : `${one.sent} bytes sent`;
    this.log(`${one.pointer}: ${one.sha256.slice(0, 12)}… (${one.bytes} bytes; ${sent})`);
    return one;
  }
}
