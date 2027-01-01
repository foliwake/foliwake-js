import { Args, Flags } from '@oclif/core';

import { CoreCommand } from '../../core-command.js';
import type { CoreInput } from '../../core-types.js';
import { storageGraphLines } from '../../render/storage-graph.js';

type GraphInput = CoreInput<'sites.storageGraph'>;
type Selector = GraphInput['pages'][number];

/** `/a/path`, or `id:<page-id>`; anything else is a page ID as other commands take it. */
function selectorOf(page: string): Selector {
  return page.startsWith('/') ? { path: page } : { id: page.replace(/^id:/, '') };
}

/** `30s`, `2m` or a plain number of seconds, in milliseconds; null: not a time. */
function millisecondsOf(text: string): number | null {
  const [, amount, unit] = /^(\d+)(s|m)?$/.exec(text) ?? [];
  if (amount === undefined || Number(amount) === 0) return null;
  return Number(amount) * (unit === 'm' ? 60_000 : 1000);
}

export default class InspectPage extends CoreCommand {
  static description =
    'Show what pages use in storage, whether each file is there and what keeps it; reads names, sizes and records ' +
    'only (admins; core sites.storageGraph)';

  static examples = [
    '<%= config.bin %> inspect page /guide/start',
    '<%= config.bin %> inspect page id:guide-start /guide/maps --diff',
    '<%= config.bin %> inspect page /guide/start --at sr_… --json'
  ];

  static strict = false;

  static args = {
    pages: Args.string({
      description: 'pages by path (/guide/start) or ID (id:guide-start), at most 5',
      required: true
    })
  };

  static flags = {
    ...CoreCommand.siteFlags,
    preview: Flags.boolean({ description: 'the current preview instead of live', exclusive: ['at'] }),
    at: Flags.string({ description: 'an earlier live release (sr_…, as `site status` and --json show it)' }),
    diff: Flags.boolean({ description: 'compare with the release before' }),
    refresh: Flags.boolean({ description: 'read the storage again, past the answer the server keeps for 30 seconds' }),
    'max-checks': Flags.integer({
      min: 1,
      description: 'check at most this many files (default 300); on the server itself only, refused with --server'
    }),
    timeout: Flags.string({
      helpValue: '30s',
      description: 'answer after at most this time (default 10s); on the server itself only, refused with --server'
    }),
    ...CoreCommand.inputFlag
  };

  async run(): Promise<unknown> {
    const { flags, argv } = await this.parse(InspectPage);
    const limits = this.limitsOf(flags['max-checks'], flags.timeout);
    const input = await this.resolveInput<GraphInput>(flags.input, async () => ({
      ...(await this.siteInput(flags.site)),
      pages: argv.map((page) => selectorOf(String(page))),
      channel: flags.preview ? 'preview' : 'live',
      ...(flags.diff ? { diff: true } : {}),
      ...(flags.refresh ? { refresh: true } : {}),
      ...(flags.at === undefined ? {} : { at: flags.at }),
      ...(limits === null ? {} : { limits })
    }));
    const graph = await this.core.sites.storageGraph(input);
    if (!this.jsonEnabled()) for (const line of storageGraphLines(graph)) this.log(line);
    return graph;
  }

  private limitsOf(checks: number | undefined, timeout: string | undefined): GraphInput['limits'] | null {
    const timeMs = timeout === undefined ? undefined : millisecondsOf(timeout);
    if (timeMs === null) this.error('--timeout is a time such as 30s or 2m.', { exit: 2 });
    if (checks === undefined && timeMs === undefined) return null;
    return { ...(checks === undefined ? {} : { checks }), ...(timeMs === undefined ? {} : { timeMs }) };
  }
}
