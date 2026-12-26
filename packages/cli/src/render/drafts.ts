// The text about draft pictures: `foliwake asset drafts`, and the stop before a preview or a publication.
import type { DraftState, JudgedDraft } from '../media/draft-states.js';

const STATES: Record<DraftState, string> = {
  new: 'new',
  different: 'different',
  matches: 'matches version',
  'not-verified': 'not verified',
  invalid: 'invalid',
};

function stateText({ state, version, current }: JudgedDraft): string {
  if (state !== 'matches') return STATES[state];
  return `${STATES[state]} ${version} (${version === current ? 'current' : 'earlier'})`;
}

/** A draft: its name and state, its file, why, and the command that sends it. */
export function draftLines(draft: JudgedDraft): string[] {
  const { name, file, says, command } = draft;
  const lines = [`${name ?? file}: ${stateText(draft)}`];
  if (!says.includes(file)) lines.push(`  ${file}`);
  lines.push(`  ${says}.`);
  if (command !== null) lines.push(`  ${command}`);
  return lines;
}
