import { AssetCommand } from '../../asset-command.js';
import type { ReferencesReport } from '../../media/references.js';
import { requireEngineFor, workingFlags } from '../../working-flags.js';

export default class AssetCheck extends AssetCommand {
  static summary = 'Whether every asset: name in the working files here leads to something in the media catalog';

  static description =
    'Reads the pages of the project here with the Foliwake engine on this computer, by the rules of a preview, and ' +
    'asks the catalog of the site about every name in them. A wrong name is told once, with each file and line. The ' +
    'files are read in a linked folder too, where `page check` checks the copy on the server. A name that only a ' +
    'draft here has is a problem, since a preview refuses it. Nothing is changed. Exits 0 when everything was checked ' +
    'and nothing is wrong; warnings alone and former names are not wrong. Exits 1 otherwise, also when something ' +
    'could not be checked.';

  static examples = ['<%= config.bin %> asset check', '<%= config.bin %> asset check --json'];

  static flags = { ...AssetCommand.targetFlags, ...workingFlags };

  async run(): Promise<ReferencesReport> {
    const { flags } = await this.parse(AssetCheck);
    requireEngineFor(flags);
    const { checkReferences, isAllRight } = await import('../../media/references.js');
    const { referencesLines } = await import('../../render/references.js');
    const report = await checkReferences(await this.askedSite(flags), flags);
    for (const line of referencesLines(report, flags)) this.log(line);
    if (!isAllRight(report)) process.exitCode = 1;
    return report;
  }
}
