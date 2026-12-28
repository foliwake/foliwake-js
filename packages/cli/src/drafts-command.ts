// Base class of the `foliwake asset` commands about the draft pictures of a project: which project and which site are
// meant, and what a printed command has to name so that it means the same.
import path from 'node:path';

import { AssetCommand, type AssetTargetFlags, UsageError } from './asset-command.js';
import { NEEDS_ENGINE, localFlag } from './core-flags.js';
import { type DraftsFolder, type ProjectDrafts, localRuntime } from './local-runtime.js';
import type { NamedTarget } from './media/add-command.js';
import { DraftsUnknown, projectDrafts } from './media/project-drafts.js';
import { readConnection } from './remote/connection.js';
import { setting } from './settings.js';

const isBelowHere = ({ shown }: DraftsFolder): boolean => !path.isAbsolute(shown) && shown.split('/')[0] !== '..';

export abstract class DraftsCommand extends AssetCommand {
  static draftsFlags = {
    ...AssetCommand.targetFlags,
    config: localFlag(
      'config',
      'project configuration whose drafts are meant (default: $FOLIWAKE_CONFIG, else ./foliwake.config.json)',
      'a local project configuration',
    ),
  };

  /** The project whose drafts are meant. */
  protected async projectOf({ config, site }: NamedTarget): Promise<ProjectDrafts> {
    if (config !== undefined && localRuntime() === null) throw new UsageError(`--config ${NEEDS_ENGINE}`);
    try {
      return await projectDrafts({ config, site: site ?? readConnection(process.cwd())?.site });
    } catch (error) {
      throw error instanceof DraftsUnknown ? new UsageError(error.message) : error;
    }
  }

  /** The site to ask: the one named, else the link of the project's code, which `dev` asks too, else the link here. */
  protected targetOf({ server, site }: AssetTargetFlags, { codeRoot }: ProjectDrafts): AssetTargetFlags {
    const isHere = path.resolve(codeRoot) === process.cwd();
    const link = server !== undefined || site !== undefined || isHere ? null : readConnection(codeRoot);
    if (link === null) return { server, site };
    this.say(`The site is that of the project's code in ${path.relative(process.cwd(), codeRoot)}.`);
    return { server: link.server, site: link.site };
  }

  /**
   * What a printed command has to name, besides the folder it runs in: the project configuration only when the drafts
   * are outside of it. For a command that names the file of a draft.
   */
  protected namedAgain(target: AssetTargetFlags, drafts: DraftsFolder, config: string | undefined): NamedTarget {
    return { ...target, config: isBelowHere(drafts) ? undefined : (config ?? setting('CONFIG')) };
  }

  /** The same for a command on a batch, which finds the drafts and the pages by the configuration: one given stays. */
  protected batchNamedAgain(target: AssetTargetFlags, drafts: DraftsFolder, config: string | undefined): NamedTarget {
    const named = this.namedAgain(target, drafts, config);
    return { ...named, config: config ?? named.config };
  }
}
