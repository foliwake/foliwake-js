// `foliwake asset send`: draft pictures that a person approves together, in two steps. `--save` writes a list of them
// and sends nothing; `--list` checks the list (media/batch-check.ts) and sends exactly what it says, or nothing.
import { Args, Flags } from '@oclif/core';

import { type Confirm, UsageError } from '../../asset-command.js';
import { EndedCommand, type Problem, problemOf } from '../../asset-report.js';
import { DraftsCommand } from '../../drafts-command.js';
import { endsCommand } from '../../files/file-end.js';
import type { DraftsFolder } from '../../local-runtime.js';
import { type NamedTarget, sendCommand } from '../../media/add-command.js';
import type { Catalog } from '../../media/add-picture.js';
import type { SignIn } from '../../media/ask-versions.js';
import {
  type BatchContext,
  type BatchState,
  type CheckedEntry,
  checkBatch,
  isToBeSent,
  requireTarget,
} from '../../media/batch-check.js';
import { BatchError, type ReadBatch, existing, readBatch, writeBatch } from '../../media/batch-list.js';
import { chooseDrafts, makeBatch } from '../../media/batch-make.js';
import { type Outcome, type SentEntry, namesInPlace, sendBatch, settled } from '../../media/batch-send.js';
import { listDrafts } from '../../media/draft-files.js';
import { type JudgedDraft, judgeDrafts } from '../../media/draft-states.js';
import { infoOf } from '../../media/plain-file.js';
import { ALL_PAGES } from '../../media/replace-guard.js';
import { Unanswered, failureBehind } from '../../media/requests.js';
import type { PictureUsage } from '../../media/usage.js';
import { type WorkingNames, workingNames } from '../../media/working-uses.js';
import { batchLines, endLines, passedOverLine, pictures, sentLine } from '../../render/batch.js';
import { notReadLines } from '../../render/usage.js';

/** One picture of the answer of --json; `outcome` is there when something was sent. */
interface ItemReport {
  name: string;
  state: BatchState;
  why?: string;
  notes: string[];
  usage?: PictureUsage;
  outcome?: Outcome;
  sent?: number;
  error?: Problem;
}

interface SendReport {
  site: string;
  server: string;
  /** The file of the list; null: none was written, since nothing is to be sent. */
  list: string | null;
  /** The SHA-256 of the list, when it was read. */
  digest?: string;
  dryRun?: boolean;
  items: ItemReport[];
  /** Drafts that were meant and are not in the list. */
  passedOver?: JudgedDraft[];
}

/** What both steps work with. */
interface Work {
  catalog: Catalog;
  folder: DraftsFolder;
  /** What the next command has to name. */
  named: NamedTarget;
  context: BatchContext;
}

const NOT_ASKED =
  'Not a terminal: look at the list with --dry-run, which prints its SHA-256, and pass that with --approved.';

const SCHEME = /^asset:/;

const itemOf = ({ entry, state, why, notes, usage }: CheckedEntry): ItemReport => ({
  name: entry.name,
  state,
  ...(why === undefined ? {} : { why }),
  notes,
  ...(usage === undefined ? {} : { usage }),
});

const isRefused = ({ state }: CheckedEntry): boolean => state === 'refused';

export default class AssetSend extends DraftsCommand {
  static summary = 'Send the draft pictures that you approved together: first a list of them, then exactly that list';

  static description =
    '`--save` writes a list of the drafts named, or of all that are new or different, shows what each would do and ' +
    'sends nothing. Take out of the list what you do not approve, and fill in title, alt text and tags of new ' +
    'pictures. `--list` compares the list with the drafts, the catalog and the pages: when anything is not as listed, ' +
    'nothing at all is sent. A terminal asks; without one, --approved takes the SHA-256 that --dry-run prints. ' +
    'Drafts stay where they are, and no page is published. After a stop the same command sends the rest. Exits 1 ' +
    'unless the catalog shows every picture of the list under its name.';

  static examples = [
    '<%= config.bin %> asset send --save batch.json',
    '<%= config.bin %> asset send signs/left-arm signs/stop --save batch.json',
    '<%= config.bin %> asset send --list batch.json --dry-run',
    '<%= config.bin %> asset send --list batch.json',
  ];

  static strict = false;

  static args = {
    names: Args.string({ description: 'with --save: the names of the drafts (default: all new or different ones)' }),
  };

  static flags = {
    ...DraftsCommand.draftsFlags,
    save: Flags.string({
      description: 'write the list to this new file; nothing is sent',
      exactlyOne: ['save', 'list'],
    }),
    list: Flags.string({ description: 'send the pictures of this list' }),
    'dry-run': Flags.boolean({ description: 'with --list: only check it and print its SHA-256', dependsOn: ['list'] }),
    approved: Flags.string({
      description: 'with --list: do not ask, the list with this SHA-256 is approved (scripts)',
      dependsOn: ['list'],
      exclusive: ['dry-run'],
    }),
    'all-pages': Flags.boolean({
      description: 'with --list: also replace pictures of which not all pages are known',
      dependsOn: ['list'],
    }),
  };

  async run(): Promise<SendReport> {
    const { argv, flags } = await this.parse(AssetSend);
    const names = (argv as string[]).map((name) => name.replace(SCHEME, ''));
    if (flags.save !== undefined) return this.save(flags.save, names, flags);
    if (names.length > 0) throw new UsageError('A list names its pictures itself: names go with --save.');
    const { list: file = '', approved, 'dry-run': dryRun = false, 'all-pages': allPages = false } = flags;
    const confirm = await this.question(dryRun || approved !== undefined, NOT_ASKED);
    const read = await readBatch(file);
    if (approved !== undefined && approved.toLowerCase() !== read.digest) {
      throw new BatchError(
        `${file} is not the list that was approved: its SHA-256 is ${read.digest}. Nothing was sent.`,
      );
    }
    return this.sendList(file, read, await this.work(flags, allPages), { dryRun, confirm });
  }

  private async work(flags: NamedTarget, allPages: boolean): Promise<Work> {
    const project = await this.projectOf(flags);
    const { drafts: folder } = project;
    const target = this.targetOf(flags, project);
    const catalog = await this.catalog(target);
    let names: Promise<WorkingNames> | null = null;
    const context: BatchContext = {
      catalog,
      folder,
      workingNames: () => (names ??= this.readNames(catalog, flags.config)),
      allPages,
    };
    return { catalog, folder, named: this.namedAgain(target, folder, flags.config), context };
  }

  private async readNames({ files, site }: Catalog, config: string | undefined): Promise<WorkingNames> {
    const names = await workingNames({ origin: files.origin, site }, { config, content: undefined });
    for (const line of notReadLines(names)) this.say(line);
    return names;
  }

  private async save(file: string, names: readonly string[], flags: NamedTarget): Promise<SendReport> {
    if ((await infoOf(file)) !== null) throw existing(file);
    const work = await this.work(flags, true); // a page that is not known stops the sending, not the list
    const { catalog, folder, named, context } = work;
    const { origin: server, site } = catalog.files;
    const report: SendReport = { site, server, list: null, items: [] };
    this.report = report;
    const whom = async (): Promise<SignIn> => ({ origin: server, site, token: catalog.files.token });
    const { drafts, pictures: read, answer } = await judgeDrafts(folder, listDrafts(folder), { whom, named });
    if (answer?.kind === 'untold') throw answer.error;
    const { chosen, passedOver } = chooseDrafts(drafts, read, names);
    report.passedOver = passedOver;
    for (const draft of passedOver) this.say(passedOverLine(draft));
    if (chosen.length === 0) return this.nothingListed(report, folder);
    const list = await makeBatch(context, chosen);
    const checked = await checkBatch(context, list.pictures);
    await writeBatch(file, list);
    report.list = file;
    report.items = checked.map(itemOf);
    for (const line of batchLines(list, checked)) this.log(line);
    this.sayNext(file, checked, named);
    if (checked.some(isRefused)) process.exitCode = 1;
    return report;
  }

  private nothingListed(report: SendReport, { shown }: DraftsFolder): SendReport {
    this.log(`No draft in ${shown} is new or different: no list was written.`);
    process.exitCode = 1;
    return report;
  }

  private sayNext(file: string, checked: readonly CheckedEntry[], named: NamedTarget): void {
    const refused = checked.filter(isRefused).map(({ entry }) => entry.name);
    const isKnown = checked.every(({ usage }) => usage === undefined || usage.complete);
    const next = sendCommand('list', file, named, isKnown ? [] : [ALL_PAGES]);
    this.log(`Nothing was sent. The list is in ${file}: remove what you do not approve.`);
    if (refused.length > 0) this.log(`Remove these too, or nothing can be sent: ${refused.join(', ')}.`);
    if (!isKnown) this.log(`Not all pages are known where a picture is replaced, so sending it needs ${ALL_PAGES}.`);
    if (next !== null) this.log(`Then: ${next}`);
  }

  private async sendList(
    file: string,
    { list, digest }: ReadBatch,
    work: Work,
    { dryRun, confirm }: { dryRun: boolean; confirm: Confirm },
  ): Promise<SendReport> {
    const { catalog, context } = work;
    const { origin: server, site } = catalog.files;
    const report: SendReport = { site, server, list: file, digest, dryRun, items: [] };
    this.report = report;
    requireTarget(list, catalog);
    const checked = await checkBatch(context, list.pictures);
    report.items = checked.map(itemOf);
    for (const line of batchLines(list, checked)) this.log(line);
    const isWhole = !checked.some(isRefused);
    if (!isWhole) this.sayRefused(checked);
    if (dryRun) this.log(`SHA-256 of the list: ${digest}`);
    else if (isWhole) return this.sendAll(work, checked, report, confirm);
    if (!isWhole) process.exitCode = 1;
    return report;
  }

  private sayRefused(checked: readonly CheckedEntry[]): void {
    const count = checked.filter(isRefused).length;
    this.say(`Nothing is sent: ${count} of ${pictures(checked.length)} refused.`);
  }

  private async sendAll(
    { catalog, folder }: Work,
    checked: readonly CheckedEntry[],
    report: SendReport,
    confirm: Confirm,
  ): Promise<SendReport> {
    const count = checked.filter(isToBeSent).length;
    if (count === 0) {
      this.log('Nothing to send.');
      return report;
    }
    if (confirm !== null && !(await confirm(`Send ${pictures(count)} to site ${catalog.site}?`))) {
      this.log('Nothing was sent.');
      process.exitCode = 1;
      return report;
    }
    report.items = checked.map((each) => ({ ...itemOf(each), outcome: isToBeSent(each) ? 'not-tried' : 'there' }));
    const ended = await this.sendEach(catalog, folder, checked, report.items);
    const isDone = await this.lookAgain(catalog, checked, report.items);
    for (const line of endLines(report.items)) this.log(line);
    if (isDone) return report;
    this.say('The same command sends what is left, as long as nobody changed it.');
    if (ended !== null) throw new EndedCommand(ended);
    process.exitCode = 1;
    return report;
  }

  /** Sends what is due and writes down what became of each. Answers the failure that ended it, if one did. */
  private async sendEach(
    catalog: Catalog,
    folder: DraftsFolder,
    checked: readonly CheckedEntry[],
    items: readonly ItemReport[],
  ): Promise<Problem | null> {
    const byName = new Map(items.map((item) => [item.name, item]));
    const ends: Problem[] = [];
    const onSent = async ({ entry: { name } }: CheckedEntry, { outcome, sent, error }: SentEntry) => {
      const item = byName.get(name)!;
      Object.assign(item, { outcome, sent });
      if (outcome === 'done' || outcome === 'there') return this.log(sentLine(name, outcome, sent));
      item.error = await this.sayUnsent(name, error);
      if (endsCommand(error)) ends.push(item.error);
    };
    try {
      await sendBatch(catalog, folder, checked, onSent);
    } catch (error) {
      if (ends.length === 0) throw error;
    } finally {
      this.transfersDone();
    }
    return ends[0] ?? null;
  }

  /** Why a picture is not known to be sent. */
  private async sayUnsent(name: string, error: unknown): Promise<Problem> {
    const problem = await this.sayFailure(failureBehind(error), name);
    if (error instanceof Unanswered) {
      const said = error.outcome === 'saved' ? 'is saved' : 'may be saved';
      this.say(`${name}: the change ${said}, and no answer said what it left (request ${error.request}).`);
    }
    return problemOf(problem, error);
  }

  /**
   * Asks the catalog what it shows now, whatever the answers of the requests were: one may have been lost, and one that
   * was sent again tells of the moment of the first. Answers whether every picture of the list is in its place.
   */
  private async lookAgain(catalog: Catalog, checked: readonly CheckedEntry[], items: ItemReport[]): Promise<boolean> {
    const entries = checked.map(({ entry }) => entry);
    let inPlace: ReadonlySet<string>;
    try {
      inPlace = await namesInPlace(catalog, entries);
    } catch (error) {
      await this.sayFailure(error, undefined);
      this.say('So it is not known what the catalog shows now.');
      return false;
    }
    for (const item of items) {
      const isShown = inPlace.has(item.name);
      const before = item.outcome!;
      item.outcome = settled(before, isShown);
      if (item.outcome === before) continue;
      const what = isShown ? 'the catalog shows it all the same' : 'the catalog does not show it now';
      this.say(`${item.name}: ${what}.`);
    }
    return inPlace.size === entries.length;
  }
}
