// `foliwake asset drafts`: the draft pictures of a project, which `foliwake dev` shows before they are in the media
// catalog, beside what the catalog has (media/draft-states.ts). It reads only: nothing is sent, changed or removed.
import path from 'node:path';

import { AssetCommand, type AssetTargetFlags, UsageError } from '../../asset-command.js';
import { type Problem, problemOf } from '../../asset-report.js';
import { NEEDS_ENGINE, localFlag } from '../../core-flags.js';
import { type DraftsFolder, type ProjectDrafts, localRuntime } from '../../local-runtime.js';
import type { NamedTarget } from '../../media/add-command.js';
import type { SignIn } from '../../media/ask-versions.js';
import { listDrafts } from '../../media/draft-files.js';
import { type JudgedDraft, isInCatalog, judgeDrafts } from '../../media/draft-states.js';
import { DraftsUnknown, projectDrafts } from '../../media/project-drafts.js';
import { readConnection } from '../../remote/connection.js';
import { setting } from '../../settings.js';

/** Pictures at the usual place of a project that names another folder. */
interface LeftDrafts {
  folder: string;
  files: string[];
}

/** The answer of --json; `error`: why the catalog gave no answer. */
interface DraftsAnswer {
  drafts: JudgedDraft[];
  left?: LeftDrafts;
  error?: Problem;
}

function linesOf({ name, file, state, version, says, command }: JudgedDraft): string[] {
  const what = state === 'matches' ? `matches version ${version}` : state.replace('-', ' ');
  const why = name === null ? says : `asset:${name}: ${says}`;
  return [`${file}: ${what}`, `  ${why}`, ...(command === null ? [] : [`  ${command}`])];
}

function leftIn(former: DraftsFolder | null): LeftDrafts | null {
  const files = former === null ? [] : listDrafts(former).map(({ file }) => file);
  return former === null || files.length === 0 ? null : { folder: former.shown, files };
}

function leftLines({ folder, files }: LeftDrafts, drafts: DraftsFolder): string[] {
  const what = `Left in ${folder}, and shown nowhere: the project keeps its draft pictures in ${drafts.shown}.`;
  return [what, ...files.map((file) => `  ${file}`), '  Move what you still need there.'];
}

const isBelowHere = ({ shown }: DraftsFolder): boolean => !path.isAbsolute(shown) && shown.split('/')[0] !== '..';

/** The project configuration that a command on a draft has to name: only a file outside this folder needs it. */
function configOf(drafts: DraftsFolder, given: string | undefined): string | undefined {
  return isBelowHere(drafts) ? undefined : (given ?? setting('CONFIG'));
}

export default class AssetDrafts extends AssetCommand {
  static summary = 'The draft pictures of this project beside the media catalog, and how to send them';

  static description =
    'A picture saved as .foliwake/drafts/signs/left-arm.png is a draft of asset:signs/left-arm: `foliwake dev` ' +
    'shows it before it is in the media catalog. A project may name another folder for its drafts ' +
    '("draftPicturesDir" in its configuration); only the Foliwake engine reads that. ' +
    'Each draft is new, different, matches version N, not verified or ' +
    'invalid; one that can be sent has its command. Nothing is sent or removed. Exits 1 unless every draft matches ' +
    'and none is left in the usual folder of a project that names another one. ' +
    'Pictures are not decoded here: a broken or animated one is found by `foliwake dev` and refused on upload.';

  static examples = ['<%= config.bin %> asset drafts', '<%= config.bin %> asset drafts --json'];

  static flags = {
    ...AssetCommand.targetFlags,
    config: localFlag(
      'config',
      'project configuration whose drafts are meant (default: $FOLIWAKE_CONFIG, else ./foliwake.config.json)',
      'a local project configuration',
    ),
  };

  async run(): Promise<DraftsAnswer> {
    const { flags } = await this.parse(AssetDrafts);
    if (flags.config !== undefined && localRuntime() === null) throw new UsageError(`--config ${NEEDS_ENGINE}`);
    const project = await this.projectOf(flags);
    const { drafts: folder, former } = project;
    const target = this.targetOf(flags, project);
    let isNamed = false;
    const whom = async (): Promise<SignIn> => {
      if (!isNamed) await this.filesClient(target); // says once which site is asked
      isNamed = true;
      return this.signIn(target);
    };
    const named = { ...target, config: configOf(folder, flags.config) };
    const { drafts, answer } = await judgeDrafts(folder, listDrafts(folder), { whom, named });
    const left = leftIn(former);
    for (const line of drafts.flatMap(linesOf)) this.log(line);
    if (drafts.length === 0) this.log(`No draft pictures in ${folder.shown}.`);
    if (left !== null) for (const line of leftLines(left, folder)) this.log(line);
    if (left !== null || !drafts.every(isInCatalog)) process.exitCode = 1;
    const told: DraftsAnswer = { drafts, ...(left === null ? {} : { left }) };
    if (answer?.kind !== 'untold') return told;
    return { ...told, error: problemOf(await this.sayFailure(answer.error, undefined), answer.error) };
  }

  private async projectOf({ config, site }: NamedTarget): Promise<ProjectDrafts> {
    try {
      return await projectDrafts({ config, site: site ?? readConnection(process.cwd())?.site });
    } catch (error) {
      throw error instanceof DraftsUnknown ? new UsageError(error.message) : error;
    }
  }

  /** The site to ask: the one named, else the link of the project's code, which `dev` asks too, else the link here. */
  private targetOf({ server, site }: AssetTargetFlags, { codeRoot }: ProjectDrafts): AssetTargetFlags {
    const isHere = path.resolve(codeRoot) === process.cwd();
    const link = server !== undefined || site !== undefined || isHere ? null : readConnection(codeRoot);
    if (link === null) return { server, site };
    this.say(`The site is that of the project's code in ${path.relative(process.cwd(), codeRoot)}.`);
    return { server: link.server, site: link.site };
  }
}
