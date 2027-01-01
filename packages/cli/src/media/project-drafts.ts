// Where the draft pictures of the project here are. The engine decides it (its src/catalog/local/drafts-folder.ts,
// foliwake/foliwake) and tells it through the local runtime. Without the engine, or with an older one, it is the usual
// place in this folder; a project that names another folder is then told so, never "no drafts".
import { readFileSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import path from 'node:path';

import { NEEDS_ENGINE } from '../core-flags.js';
import { type DraftsFolder, type ProjectDrafts, type ProjectDraftsOptions, localRuntime } from '../local-runtime.js';
import { PROJECT_FILE } from '../project-folder.js';
import { setting } from '../settings.js';
import { DraftUnreachable, placeOf, reach } from './draft-path.js';

/** The key of a site in the project file that names its drafts folder. */
const SETTING = 'draftPicturesDir';

/** Nobody can say where the drafts of the chosen project are; the message says why. */
export class DraftsUnknown extends Error {}

/** The usual place in this folder. */
function usualHere(): ProjectDrafts {
  const here = process.cwd();
  const guarded = ['.foliwake', '.foliwake/drafts'].map((shown) => ({ path: path.join(here, shown), shown }));
  return { drafts: { ...guarded[1], guarded, isNamed: false }, former: null, codeRoot: here };
}

/** Whether a site of the project file names a drafts folder. Its value is not read. */
export function namesDraftsFolder(file: string = setting('CONFIG') ?? PROJECT_FILE): boolean {
  try {
    const { sites } = JSON.parse(readFileSync(file, 'utf8')) as { sites: object[] };
    return sites.some((site) => SETTING in site);
  } catch {
    return false; // no project file, or none that names anything
  }
}

async function askEngine(options: ProjectDraftsOptions): Promise<ProjectDrafts | null> {
  const runtime = localRuntime();
  if (runtime === null) throw new DraftsUnknown(`A project configuration ${NEEDS_ENGINE}`);
  if (runtime.projectDrafts === undefined) {
    throw new DraftsUnknown('The Foliwake engine on this computer is older than this command: update it.');
  }
  try {
    return await runtime.projectDrafts(options);
  } catch (error) {
    const { message, fields = [] } = (await runtime.failure(error)).coreError;
    throw new DraftsUnknown([message, ...fields.map((field) => field.message)].join('\n'));
  }
}

/** The drafts folder of the project that --config, FOLIWAKE_CONFIG or this folder names. Throws DraftsUnknown. */
export async function projectDrafts(options: ProjectDraftsOptions): Promise<ProjectDrafts> {
  try {
    return (await askEngine(options)) ?? usualHere();
  } catch (error) {
    if (!(error instanceof DraftsUnknown) || options.config !== undefined) throw error;
    if (!namesDraftsFolder()) return usualHere();
    const why = `The project file names the folder of its draft pictures ("${SETTING}"), which was not looked at.`;
    throw new DraftsUnknown(`${why} ${error.message}`);
  }
}

/** The steps from the real `folder` down to `target`, whose last name is not followed; null when it is not below. */
async function stepsBelow(folder: string, target: string): Promise<string[] | null> {
  const resolved = path.resolve(target);
  const real = (place: string) => realpath(place).catch(() => null);
  const [root, parent] = [await real(folder), await real(path.dirname(resolved))];
  if (root === null || parent === null) return null;
  const relative = path.relative(root, path.join(parent, path.basename(resolved)));
  const steps = relative.split(path.sep);
  return relative === '' || path.isAbsolute(relative) || steps[0] === '..' ? null : steps;
}

/**
 * The path of `target`, when it is a regular file in the drafts folder that no link leads to; else null. A hidden name
 * is no draft.
 */
export async function draftAt(drafts: DraftsFolder, target: string): Promise<string | null> {
  const steps = await stepsBelow(drafts.path, target);
  if (steps === null || steps.some((step) => step.startsWith('.'))) return null;
  const file = [drafts.shown, ...steps].join('/');
  try {
    return reach(drafts, file).isFile() ? placeOf(drafts, file) : null;
  } catch (error) {
    if (error instanceof DraftUnreachable) return null;
    throw error;
  }
}
