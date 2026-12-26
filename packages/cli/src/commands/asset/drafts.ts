// `foliwake asset drafts`: the pictures of `.foliwake/drafts/`, which `foliwake dev` shows before they are in the media
// catalog, beside what the catalog has (media/draft-states.ts). It reads only: nothing is sent, changed or removed.
import { AssetCommand } from '../../asset-command.js';
import { type Problem, problemOf } from '../../asset-report.js';
import type { SignIn } from '../../media/ask-versions.js';
import { DRAFTS_FOLDER, listDrafts } from '../../media/draft-files.js';
import { type JudgedDraft, isInCatalog, judgeDrafts } from '../../media/draft-states.js';

/** The answer of --json; `error`: why the catalog gave no answer. */
interface DraftsAnswer {
  drafts: JudgedDraft[];
  error?: Problem;
}

function linesOf({ name, file, state, version, says, command }: JudgedDraft): string[] {
  const what = state === 'matches' ? `matches version ${version}` : state.replace('-', ' ');
  const why = name === null ? says : `asset:${name}: ${says}`;
  return [`${file}: ${what}`, `  ${why}`, ...(command === null ? [] : [`  ${command}`])];
}

export default class AssetDrafts extends AssetCommand {
  static summary = 'The draft pictures of this project beside the media catalog, and how to send them';

  static description =
    `A picture saved as ${DRAFTS_FOLDER}/signs/left-arm.png is a draft of asset:signs/left-arm: \`foliwake dev\` ` +
    'shows it before it is in the media catalog. Each draft is new, different, matches version N, not verified or ' +
    'invalid; one that can be sent has its command. Nothing is sent or removed. Exits 1 unless every draft matches. ' +
    'Pictures are not decoded here: a broken or animated one is found by `foliwake dev` and refused on upload.';

  static examples = ['<%= config.bin %> asset drafts', '<%= config.bin %> asset drafts --json'];

  static flags = { ...AssetCommand.targetFlags };

  async run(): Promise<DraftsAnswer> {
    const { flags } = await this.parse(AssetDrafts);
    const root = process.cwd();
    let isNamed = false;
    const whom = async (): Promise<SignIn> => {
      if (!isNamed) await this.filesClient(flags); // says once which site is asked
      isNamed = true;
      return this.signIn(flags);
    };
    const { drafts, answer } = await judgeDrafts(root, listDrafts(root), { whom, named: flags });
    for (const line of drafts.flatMap(linesOf)) this.log(line);
    if (drafts.length === 0) this.log(`No draft pictures in ${DRAFTS_FOLDER}.`);
    if (!drafts.every(isInCatalog)) process.exitCode = 1;
    if (answer?.kind !== 'untold') return { drafts };
    return { drafts, error: problemOf(await this.sayFailure(answer.error, undefined), answer.error) };
  }
}
