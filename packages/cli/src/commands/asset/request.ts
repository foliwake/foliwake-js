import { Args } from '@oclif/core';

import { AssetCommand } from '../../asset-command.js';

const SAID = {
  applied: 'the change is saved.',
  void: 'the change was refused and saved nothing',
  pending: 'the change is written and not finished; the next change of the catalog finishes it. Ask again then.',
  unknown: 'the catalog has no such change. If the command ended just now, ask once more; then run it again.',
};

export default class AssetRequest extends AssetCommand {
  static summary = 'What became of a change of the media catalog whose answer was lost';

  static examples = ['<%= config.bin %> asset request rq_20260105T100000Z_2c3d4e5f6a7b'];

  static args = { id: Args.string({ description: 'the request id the failed command printed', required: true }) };

  static flags = { ...AssetCommand.targetFlags };

  async run(): Promise<unknown> {
    const { args, flags } = await this.parse(AssetRequest);
    const { core, site } = await this.catalog(flags);
    const { readOnce } = await import('../../media/requests.js');
    const answer = await readOnce(() => core.media.request({ site, request: args.id }));
    const reason = answer.reason === null ? '' : ` (${answer.reason})`;
    this.log(`${answer.request}: ${SAID[answer.state]}${reason}`);
    return answer;
  }
}
