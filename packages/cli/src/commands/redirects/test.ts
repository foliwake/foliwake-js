import { Args, Flags } from '@oclif/core';
import { CoreCommand } from '../../core-command.js';
import { oneLine } from '../../lib/plain-text.js';
import { checkMissing, pathOf, readPaths, writeMissing } from '../../redirects/addresses.js';
import { channelFlag, exitFlag, writeRedirectJson } from '../../redirects/display.js';
import { askListener } from '../../redirects/listener.js';
import { refuse, testPaths } from '../../redirects/read.js';
import { results } from '../../redirects/results.js';

export default class RedirectsTest extends CoreCommand {
  static description =
    'Test paths against a release or ask the site directly. Hosts, queries and fragments are dropped.';
  static examples = [
    '<%= config.bin %> redirects test /old',
    '<%= config.bin %> redirects test --file old.csv --column URL --missing missing.csv',
    '<%= config.bin %> redirects test --url https://example.org /old',
  ];
  static args = { address: Args.string({ description: 'a path or a full URL' }) };
  static flags = {
    ...CoreCommand.siteFlags,
    channel: channelFlag,
    'exit-code': exitFlag('if any tested address returns 404'),
    url: Flags.string({
      exclusive: ['server', 'site', 'channel', 'config'],
      description: 'ask this origin directly with HEAD (first 100 only), without following redirects',
    }),
    file: Flags.string({ description: 'one address per line or a CSV file with commas or semicolons' }),
    column: Flags.string({ dependsOn: ['file'], description: 'the CSV column heading' }),
    missing: Flags.string({ dependsOn: ['file'], description: 'write distinct missing paths to a new CSV file' }),
  };

  protected needsCore(flags: Record<string, unknown>) {
    return flags.url === undefined;
  }

  protected logJson = writeRedirectJson;

  async run(): Promise<unknown> {
    const { args, flags } = await this.parse(RedirectsTest);
    if ((args.address === undefined) === (flags.file === undefined)) refuse('Give one address or --file.');
    if (flags.missing !== undefined) await checkMissing(flags.missing);
    const paths =
      flags.file !== undefined
        ? await readPaths(flags.file, flags.column, (line) => this.say(line))
        : [pathOf(args.address!)];
    const data =
      flags.url !== undefined
        ? await askListener(flags.url, paths)
        : await testPaths(
            this.core,
            { ...(await this.siteInput(flags.site)), channel: flags.channel ?? 'preview' },
            paths,
          );
    const answers = Array.isArray(data) ? data : data.answers;
    const { lines, missing, exit, warning } = results(paths, answers, !!flags.file, flags['exit-code']);
    if (warning) this.say(warning);
    if (flags.missing && !warning) await writeMissing(flags.missing, missing);
    if (!this.jsonEnabled()) {
      if (!Array.isArray(data)) this.log(oneLine(`Release ${data.release}`));
      for (const line of lines()) this.log(line);
    }
    process.exitCode = exit;
    return flags.file ? data : answers[0];
  }
}
