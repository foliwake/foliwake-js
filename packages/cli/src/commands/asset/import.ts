// `foliwake asset import <folder>`: the pictures of an export become items of a site's media catalog, under the same
// names (media/import-pictures.ts). It tells its plan first, and nothing is ever deleted.
import { Args, Flags } from '@oclif/core';

import { AssetCommand, UsageError } from '../../asset-command.js';
import { EndedCommand, type Problem, problemOf } from '../../asset-report.js';
import { endsCommand } from '../../files/file-end.js';
import type { Catalog } from '../../media/add-picture.js';
import type { ExportList } from '../../media/export-list.js';
import type { Decision, State, Word } from '../../media/import-plan.js';
import { type ImportedItem, importPictures, planImport } from '../../media/import-pictures.js';
import { Unanswered, failureBehind } from '../../media/requests.js';
import { doneLine, planLines } from '../../render/media-copy.js';

/** One item of the answer of --json: what the plan said, and what became of it when there was work. */
interface ItemReport extends Partial<Omit<ImportedItem, 'name'>> {
  name: string;
  state: State;
  /** Of an item that is refused, with the server's code where it has one. */
  why?: string;
  code?: string;
  /** Why it failed. */
  error?: Problem;
  notes: string[];
  /** The words of the site's item that differ and were left. */
  differs: Word[];
}

interface ImportReport {
  site: string;
  from: Pick<ExportList, 'server' | 'site' | 'takenAt'>;
  dryRun: boolean;
  items: ItemReport[];
}

function plannedItem({ item, state, why, code, notes, differs }: Decision): ItemReport {
  const reason = { ...(why === undefined ? {} : { why }), ...(code === undefined ? {} : { code }) };
  return { name: item.name, state, ...reason, notes, differs };
}

const isLeftOut = ({ state, outcome }: ItemReport): boolean =>
  state === 'different' || state === 'refused' || outcome === 'failed' || outcome === 'not-tried';

const NOT_ASKED = 'Not a terminal: pass --yes to import without being asked, or --dry-run to see the plan.';

export default class AssetImport extends AssetCommand {
  static summary = 'Put the pictures of an export into the media catalog of a site, under the same names';

  static description =
    'Reads a folder that `foliwake asset export` wrote, checks its files and shows a plan before anything is sent: ' +
    'new items, those there already with the same picture, those with another picture under the name, and refused ' +
    'ones. Items come with title, alt texts, tags and former names, and with all versions when the export has them. ' +
    'What is there stays as it is without --new-versions or --set-texts, and nothing is deleted. Run it again after ' +
    'a stop: it does what is left. Exits 1 when an item of the list is not in the site as asked.';

  static examples = [
    '<%= config.bin %> asset import ../pictures-backup --dry-run',
    '<%= config.bin %> asset import ../pictures-backup --site new-site --yes',
  ];

  static args = { folder: Args.string({ description: 'the folder of the export', required: true }) };

  static flags = {
    ...AssetCommand.targetFlags,
    'dry-run': Flags.boolean({ description: 'only show the plan' }),
    yes: Flags.boolean({ description: 'do not ask (scripts)' }),
    'new-versions': Flags.boolean({
      description: 'where a name shows another picture: add the one of the export as its new version',
    }),
    'set-texts': Flags.boolean({
      description: 'give items that are there the title, alt text and tags of the list',
    }),
  };

  async run(): Promise<ImportReport> {
    const { args, flags } = await this.parse(AssetImport);
    const isDry = flags['dry-run'] ?? false;
    const confirm = await this.question(isDry || (flags.yes ?? false));
    const { openFolder, readList } = await import('../../media/export-folder.js');
    const root = await openFolder(args.folder, { make: false });
    const list = await readList(root);
    const catalog = await this.catalog(flags);
    const options = { newVersions: flags['new-versions'] ?? false, setTexts: flags['set-texts'] ?? false };
    const decisions = await planImport(catalog, root, list, options);
    const { server, site, takenAt } = list;
    const items = decisions.map(plannedItem);
    const report: ImportReport = { site: catalog.site, from: { server, site, takenAt }, dryRun: isDry, items };
    this.report = report;
    for (const line of planLines(list, decisions)) this.log(line);
    if (!isDry) await this.importAll(catalog, root, decisions, report, confirm);
    if (items.some(isLeftOut)) process.exitCode = 1;
    return report;
  }

  /** How to ask before the import; null: not at all. */
  private async question(isAnswered: boolean): Promise<((message: string) => Promise<boolean>) | null> {
    if (isAnswered) return null;
    const { terminalConfirm } = await import('../../project-publish.js');
    const confirm = this.jsonEnabled() ? null : terminalConfirm(process.stdin, process.stdout);
    if (!confirm) throw new UsageError(NOT_ASKED);
    return confirm;
  }

  private async importAll(
    catalog: Catalog,
    root: string,
    decisions: readonly Decision[],
    { items }: ImportReport,
    confirm: ((message: string) => Promise<boolean>) | null,
  ): Promise<void> {
    const count = decisions.filter(({ work }) => work !== null).length;
    if (count === 0) return this.log('Nothing to import.');
    const byName = new Map(items.map((item) => [item.name, item]));
    for (const { item, work } of decisions) if (work !== null) byName.get(item.name)!.outcome = 'not-tried';
    const isWanted = confirm === null || (await confirm(`Import ${count} item(s) into site ${catalog.site}?`));
    if (!isWanted) return this.log('Nothing was changed.');
    let ended: Problem | null = null;
    const onImported = async (done: ImportedItem, decision: Decision, error?: unknown) => {
      Object.assign(byName.get(done.name)!, done);
      if (error === undefined) return this.log(doneLine(decision, done.sent));
      const problem = await this.sayUndone(done, error);
      byName.get(done.name)!.error = problem;
      if (endsCommand(error)) ended ??= problem;
    };
    try {
      await importPictures(catalog, root, decisions, onImported);
    } catch (error) {
      throw ended === null ? error : new EndedCommand(ended);
    } finally {
      this.sayEnd(items);
    }
  }

  /** Why an item is not done, and what is saved of it all the same. */
  private async sayUndone({ name, changes }: ImportedItem, error: unknown): Promise<Problem> {
    const problem = await this.sayFailure(failureBehind(error), name);
    if (changes > 0) this.say(`${name}: begun and not finished (${changes} change(s) saved).`);
    if (error instanceof Unanswered) {
      this.say(`${name}: the last change may be saved all the same (request ${error.request}).`);
    }
    return problemOf(problem, error);
  }

  private sayEnd(items: readonly ItemReport[]): void {
    this.transfersDone();
    const countOf = (outcome: ImportedItem['outcome']) => items.filter((item) => item.outcome === outcome).length;
    const [failed, left] = [countOf('failed'), countOf('not-tried')];
    this.log(`${countOf('done')} item(s) imported.`);
    const undone = items.filter(({ outcome }) => outcome === 'failed').map(({ name }) => name);
    if (failed > 0) this.say(`Failed: ${undone.join(', ')}.`);
    if (left > 0) this.say(`${left} more item(s) not tried.`);
    const alone = items.filter(({ state }) => state === 'different' || state === 'refused').length;
    if (alone > 0) this.say(`${alone} item(s) left out, as the plan says.`);
    if (failed + left > 0) this.say('Run the same command again: it looks at the site first and does what is left.');
  }
}
