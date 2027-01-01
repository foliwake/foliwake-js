// create-foliwake: what coding agents get in a new project. The engine's skill for pages and blocks goes to
// `.agents/skills/foliwake-authoring/` (the shared folder of project skills; agents that do not scan it, such as
// Claude Code, which scans `.claude/skills/`, are sent to it by AGENTS.md). AGENTS.md says to read it before writing
// a page or a block: a new file, or one section added to the AGENTS.md a demo already has.
import type { ProjectFile } from './files.js';
import { PROJECT_SKILL_DIR, agentSkillFiles } from './starters.js';

export const AGENTS_FILE = 'AGENTS.md';
const SECTION_TITLE = '## Foliwake pages and blocks';

const SECTION = [
  SECTION_TITLE,
  '',
  'Before you write or change a page (`content/**/*.md`), a block (`components/<name>/`) or a block example,',
  `read the skill \`${PROJECT_SKILL_DIR}/SKILL.md\` and follow it; it links its references. Agents that load`,
  'skills from `.agents/skills/` find it there; every other agent reads the file.',
  '',
  'Check your work: `foliwake page check` (pages and block examples, with the Foliwake CLI) and',
  '`npx @foliwake/site-check` (the code). Rules of this site, written in this file or in `README.md`, win over the',
  'skill.',
  '',
  'The skill is a copy of `skills/foliwake-authoring` of the engine (https://github.com/foliwake/foliwake), made by',
  'create-foliwake. Do not edit it: a newer create-foliwake brings a newer copy.',
  '',
].join('\n');

const NEW_FILE = [
  '# Agents',
  '',
  'The frontend of a Foliwake site: blocks in `components/`, styles, and local sample pages in `content/`.',
  '`README.md` describes the folders and the commands.',
  '',
  SECTION,
].join('\n');

/** AGENTS.md with the section: new, as it was when it already sends agents to the skill, or with the section added. */
function agentsText(existing: Buffer | undefined): Buffer {
  if (existing === undefined) return Buffer.from(NEW_FILE);
  const text = existing.toString('utf8');
  if (text.includes(`${PROJECT_SKILL_DIR}/SKILL.md`)) return existing;
  const separator = text.endsWith('\n') ? '\n' : '\n\n';
  return Buffer.from(`${text}${separator}${SECTION}`);
}

/** The files with the agent skill (it replaces any copy the files had) and AGENTS.md, sorted by path. */
export async function withAgentSkill(files: readonly ProjectFile[]): Promise<ProjectFile[]> {
  const isOldCopy = (file: string): boolean => file.startsWith(`${PROJECT_SKILL_DIR}/`);
  const all = new Map(files.filter((file) => !isOldCopy(file.path)).map((file) => [file.path, file.bytes]));
  for (const [file, bytes] of await agentSkillFiles()) all.set(file, bytes);
  all.set(AGENTS_FILE, agentsText(all.get(AGENTS_FILE)));
  const sorted = [...all].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return sorted.map(([file, bytes]) => ({ path: file, bytes }));
}
