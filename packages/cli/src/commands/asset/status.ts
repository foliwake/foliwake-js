// `foliwake asset status [folder]` (file-layer §6.3): every pointer of the folder: what the site's store has
// (present, missing, refused, or stored and not accepted yet), whether the user's cache holds it, and whether a page of
// the folder links it. Asks the server with a `check` batch, which begins no upload.
import { Args } from '@oclif/core';

import { AssetCommand } from '../../asset-command.js';
import type { PointerStatus } from '../../files/assets.js';

function stateLine(state: PointerStatus): string {
  const notes = [state.cached ? 'cached locally' : null, state.unused ? 'unused' : null].filter(Boolean);
  const store = state.code ? `${state.store} (${state.code})` : state.store;
  return `${state.path}: ${store}${notes.length > 0 ? `; ${notes.join(', ')}` : ''}`;
}

export default class AssetStatus extends AssetCommand {
  static summary = 'The pointers of a folder: stored, missing or refused; cached locally; unused';

  static examples = ['<%= config.bin %> asset status'];

  static args = { folder: Args.string({ description: 'the content folder', default: 'content' }) };

  static flags = { ...AssetCommand.targetFlags };

  async run(): Promise<unknown> {
    const { args, flags } = await this.parse(AssetStatus);
    const { assetStatus } = await import('../../files/assets.js');
    const folder = await this.assetPath(args.folder);
    const report = await assetStatus(await this.filesClient(flags), folder);
    for (const state of report.states) this.log(stateLine(state));
    for (const problem of report.problems) this.say(problem);
    if (report.problems.length > 0) process.exitCode = 1;
    if (report.states.length === 0) this.log('No pointers in this folder.');
    return report;
  }
}
