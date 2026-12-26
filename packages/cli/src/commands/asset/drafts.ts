// `foliwake asset drafts`: the pictures of `.foliwake/drafts/`, which `foliwake dev` shows before they are in the media
// catalog, beside what the catalog has (media/draft-states.ts). It reads only: nothing is sent, changed or removed.
import type { Problem } from '../../asset-report.js';
import { problemOf } from '../../asset-report.js';
import { AssetCommand, type AssetTargetFlags } from '../../asset-command.js';
import { DRAFTS_FOLDER, type DraftFile, listDrafts } from '../../media/draft-files.js';
import { type JudgedDraft, isInCatalog, judgeDrafts } from '../../media/draft-states.js';
import { draftLines } from '../../render/drafts.js';

/** The answer of --json; `error`: why the catalog gave no answer. */
interface DraftsAnswer {
  drafts: JudgedDraft[];
  error?: Problem;
}

export default class AssetDrafts extends AssetCommand {
  static summary = 'The draft pictures of this project that are not in the media catalog yet';

  static description =
    `A picture saved as ${DRAFTS_FOLDER}/signs/left-arm.png is a draft of asset:signs/left-arm: \`foliwake dev\` ` +
    'shows it, and no other page does until it is sent. For each draft: its state beside the catalog of the site ' +
    '(new, different, matches version N, not verified, invalid) and the command that sends it. Nothing is sent or ' +
    'removed. Exits 1 when a draft is new, different, not verified or invalid.';

  static examples = ['<%= config.bin %> asset drafts', '<%= config.bin %> asset drafts --json'];

  static flags = { ...AssetCommand.targetFlags };

  async run(): Promise<DraftsAnswer> {
    const { flags } = await this.parse(AssetDrafts);
    const found = await listDrafts(process.cwd());
    if (found === null || found.length === 0) {
      this.log(found === null ? `No drafts: there is no folder ${DRAFTS_FOLDER}.` : `No drafts in ${DRAFTS_FOLDER}.`);
      return { drafts: [] };
    }
    return this.reported(found, flags);
  }

  private async reported(found: readonly DraftFile[], flags: AssetTargetFlags): Promise<DraftsAnswer> {
    const { core, site } = await this.catalog(flags);
    const { drafts, answer } = await judgeDrafts(found, { cwd: process.cwd(), core, site, named: flags });
    for (const draft of drafts) for (const line of draftLines(draft)) this.log(line);
    const open = drafts.filter((draft) => !isInCatalog(draft)).length;
    const sum = open === 0 ? 'every draft is in the media catalog' : `${open} not in the media catalog as here`;
    this.log(`${drafts.length} draft(s): ${sum}.`);
    if (open > 0) process.exitCode = 1;
    if (answer?.kind !== 'untold') return { drafts };
    return { drafts, error: problemOf(await this.sayFailure(answer.error, undefined), answer.error) };
  }
}
