// Base class of the `foliwake asset` commands on several drafts together (`send`, `review`): the catalog, the drafts
// folder and the working files they look at, and what a printed command has to name.
import { DraftsCommand } from './drafts-command.js';
import type { DraftsFolder } from './local-runtime.js';
import type { NamedTarget } from './media/add-command.js';
import type { Catalog } from './media/add-item.js';
import type { BatchContext } from './media/batch-check.js';
import type { BatchWork } from './media/batch-prepare.js';
import { type WorkingNames, workingNames } from './media/working-uses.js';
import { notReadLines } from './render/usage.js';

/** The scheme people copy with a name. */
const SCHEME = /^asset:/;

export const draftNames = (argv: readonly unknown[]): string[] =>
  (argv as string[]).map((name) => name.replace(SCHEME, ''));

export abstract class BatchCommand extends DraftsCommand {
  private readonly toldOfNames = new Set<string>();

  protected async work(flags: NamedTarget, allPages: boolean): Promise<BatchWork> {
    const project = await this.projectOf(flags);
    const { drafts: folder } = project;
    const target = this.targetOf(flags, project);
    const catalog = await this.catalog(target);
    const named = this.batchNamedAgain(target, folder, flags.config);
    return { catalog, folder, named, context: this.contextOf(catalog, folder, flags.config, allPages) };
  }

  /** What a check looks at. The working files are read once for each context. */
  protected contextOf(
    catalog: Catalog,
    folder: DraftsFolder,
    config: string | undefined,
    allPages: boolean,
  ): BatchContext {
    let names: Promise<WorkingNames> | null = null;
    return { catalog, folder, workingNames: () => (names ??= this.readNames(catalog, config)), allPages };
  }

  /** The names in the working files as they are now. What was not read is told once, however often they are read. */
  protected async readNames({ files, site }: Catalog, config: string | undefined): Promise<WorkingNames> {
    const names = await workingNames({ origin: files.origin, site }, { config, content: undefined });
    for (const line of notReadLines(names)) {
      if (!this.toldOfNames.has(line)) this.say(line);
      this.toldOfNames.add(line);
    }
    return names;
  }
}
