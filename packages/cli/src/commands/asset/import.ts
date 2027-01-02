// `foliwake asset import <folder>`: the files of an export become items of a site's media catalog, under the same
// names (media/import-plan.ts, media/import-pictures.ts). It only adds.
import path from 'node:path';

import { Args, Flags } from '@oclif/core';

import { AssetCommand } from '../../asset-command.js';
import { EndedCommand, type Problem, problemOf } from '../../asset-report.js';
import { endsCommand } from '../../files/file-end.js';
import type { Catalog } from '../../media/add-item.js';
import { ExportError, type ExportList, LIST_FILE, LIST_MAX_BYTES, parseList } from '../../media/export-list.js';
import { type Decision, type State, formerNamesOf, planImport } from '../../media/import-plan.js';
import { type ImportedItem, importPictures } from '../../media/import-pictures.js';
import { ImportRecord } from '../../media/import-record.js';
import { bytesIn } from '../../media/plain-file.js';
import { Unanswered, failureBehind } from '../../media/requests.js';
import { doneLine, planLines } from '../../render/media-copy.js';
import type { Refused } from '../../setting-hint.js';
import { type Confirm, yesFlag } from '../../terminal.js';

/** One item of the answer of --json: what the plan said, and what became of it when there was work. */
interface ItemReport extends Partial<Omit<ImportedItem, 'name'>> {
  name: string;
  state: State;
  why?: string;
  /** The code of the server's refusal in the plan. */
  code?: string;
  notes: string[];
  /** The former names it gets with this import. */
  formerNames: string[];
  error?: Problem;
}

interface ImportReport {
  site: string;
  from: Pick<ExportList, 'server' | 'site' | 'takenAt'>;
  dryRun: boolean;
  items: ItemReport[];
}

const isInSite = ({ state, outcome }: ItemReport): boolean => state === 'there' || outcome === 'done';

const willBe = ({ state }: ItemReport): boolean => ['there', 'new', 'unfinished'].includes(state);

const NOT_ASKED = 'Not a terminal: pass --yes to import without being asked, or --dry-run to see the plan.';

const nothingImported = (damaged: number, all: number): string =>
  `Nothing can be imported: the files of ${damaged} of ${all} items are in the way. Put the right ones there, or take ` +
  `these items out of ${LIST_FILE}.`;

/** What the server refuses in the plan. */
const refusedOf = (decisions: readonly Decision[]): Refused[] =>
  decisions.flatMap(({ code, item }) => (code === undefined ? [] : [{ code, file: `${item.name}.${item.ext}` }]));

export default class AssetImport extends AssetCommand {
  static summary = 'Add the files of an export to the media catalog of a site, under the same names';

  static description =
    'Reads a folder of `foliwake asset export`, checks it and shows a plan before anything is sent. When a file ' +
    'of the folder is missing, another one or refused here, nothing is sent at all. It only adds: an ' +
    'item of the site that has one of the names is left as it is. New items get title, alt texts, tags and former ' +
    'names. After a stop the same command on this computer goes on with what nobody changed since. Exits 1 when a ' +
    'file of the list is not in the site under its name.';

  static examples = [
    '<%= config.bin %> asset import ../media-2026-12-27 --site new-site --dry-run',
    '<%= config.bin %> asset import ../media-2026-12-27 --site new-site',
  ];

  static args = { folder: Args.string({ description: 'the folder of the export', required: true }) };

  static flags = {
    ...AssetCommand.targetFlags,
    'dry-run': Flags.boolean({ description: 'only show the plan' }),
    ...yesFlag('do not ask (scripts)'),
  };

  async run(): Promise<ImportReport> {
    const { args, flags } = await this.parse(AssetImport);
    const dryRun = flags['dry-run'] ?? false;
    const confirm = await this.question(dryRun || (flags.yes ?? false), NOT_ASKED);
    const root = path.resolve(args.folder);
    const bytes = await bytesIn(root, LIST_FILE, LIST_MAX_BYTES);
    if (bytes === null) throw new ExportError(`${root} is no finished export: it has no ${LIST_FILE}.`);
    const list = parseList(bytes);
    const catalog = await this.catalog(flags);
    const { server, site, takenAt } = list;
    const report: ImportReport = { site: catalog.site, from: { server, site, takenAt }, dryRun, items: [] };
    this.report = report;
    const record = await ImportRecord.open(catalog, bytes, dryRun);
    try {
      const decisions = await planImport(catalog, root, list.items, record);
      report.items = decisions.map((decision) => {
        const { item, work: _work, isDamaged: _isDamaged, ...said } = decision;
        return { name: item.name, ...said, formerNames: formerNamesOf(decision) };
      });
      for (const line of planLines(list, decisions)) this.log(line);
      await this.sayHints(refusedOf(decisions));
      const damaged = decisions.filter(({ isDamaged }) => isDamaged).length;
      if (damaged > 0) this.say(nothingImported(damaged, decisions.length));
      else if (!dryRun) await this.importAll(catalog, root, decisions, record, report.items, confirm);
    } finally {
      record.close();
    }
    if (!report.items.every(dryRun ? willBe : isInSite)) process.exitCode = 1;
    return report;
  }

  private async importAll(
    catalog: Catalog,
    root: string,
    decisions: readonly Decision[],
    record: ImportRecord,
    items: ItemReport[],
    confirm: Confirm | null,
  ): Promise<void> {
    const count = decisions.filter(({ work }) => work !== null).length;
    if (count === 0) return this.log('Nothing to import.');
    if (confirm !== null && !(await confirm(`Add ${count} file(s) to site ${catalog.site}?`))) {
      return this.log('Nothing was changed.');
    }
    const byName = new Map(items.map((item) => [item.name, item]));
    for (const { item, work } of decisions) if (work !== null) byName.get(item.name)!.outcome = 'not-tried';
    let ended: Problem | null = null;
    const onImported = async (done: ImportedItem, { name }: { name: string }, error?: unknown) => {
      Object.assign(byName.get(name)!, done);
      if (error === undefined) return this.log(doneLine(done));
      const problem = await this.sayUndone(done, error);
      byName.get(name)!.error = problem;
      if (endsCommand(error)) ended ??= problem;
    };
    try {
      await importPictures(catalog, root, decisions, record, onImported);
    } catch (error) {
      throw ended === null ? error : new EndedCommand(ended);
    } finally {
      this.sayEnd(items);
    }
  }

  /** Why an item is not finished, and what is saved of it all the same. */
  private async sayUndone({ name, changes }: ImportedItem, error: unknown): Promise<Problem> {
    const problem = await this.sayFailure(failureBehind(error), name);
    if (error instanceof Unanswered) {
      const said = error.outcome === 'saved' ? 'is saved' : 'may be saved';
      this.say(`${name}: the last change ${said}, and no answer said what it left (request ${error.request}).`);
    }
    if (changes > 0) this.say(`${name}: ${changes} change(s) saved, not finished.`);
    return problemOf(problem, error);
  }

  private sayEnd(items: readonly ItemReport[]): void {
    this.transfersDone();
    const withOutcome = (outcome: ImportedItem['outcome']) => items.filter((item) => item.outcome === outcome);
    const [failed, left] = [withOutcome('failed'), withOutcome('not-tried')];
    // `outcome` of an error: the last change is saved, or may be, and nobody said what it left.
    const open = failed.filter(({ error }) => error?.outcome !== undefined);
    const not = failed.filter((item) => !open.includes(item));
    this.log(`${withOutcome('done').length} file(s) ${open.length > 0 ? 'confirmed ' : ''}imported.`);
    const namesOf = (some: readonly ItemReport[]) => some.map(({ name }) => name).join(', ');
    if (open.length > 0) this.say(`Import not confirmed complete: ${namesOf(open)}.`);
    if (not.length > 0) this.say(`Not imported: ${namesOf(not)}.`);
    if (left.length > 0) this.say(`${left.length} more not tried.`);
    if (failed.length + left.length > 0) this.say('The same command again, on this computer, does what can be done.');
  }
}
