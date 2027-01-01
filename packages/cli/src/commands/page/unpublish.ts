import { Args } from '@oclif/core';

import type { CoreInput } from '../../core-types.js';
import { writeRedirectJson } from '../../redirects/display.js';
import { oneLine } from '../../lib/plain-text.js';
import {
  type Review,
  alreadyLive,
  approval,
  incomplete,
  needsOmissions,
  resultOf,
  pagesReviewFlags,
  reviewLines,
  reviewOf,
  reviewQuestion,
} from '../../redirects/review.js';
import { CoreCommand } from '../../core-command.js';
import { longWriteReport } from '../../render/operation-result.js';

export default class PageUnpublish extends CoreCommand {
  protected static readonly needs = 'publish.live' as const;

  static description =
    'Remove pages from the live site. Asks first. Refused when live is not the release you expected ' +
    '(core channels.unpublish)';

  static examples = [
    '<%= config.bin %> page unpublish help --expect sr_…   # the live release `site status` shows',
    '<%= config.bin %> page unpublish old-page other --latest-live --yes --json   # scripts',
  ];

  static strict = false;

  static args = { pages: Args.string({ description: 'page IDs to take off live', required: true }) };

  static flags = {
    ...CoreCommand.siteFlags,
    ...pagesReviewFlags,
    ...CoreCommand.expectLiveFlags,
    ...CoreCommand.yesFlag,
    ...CoreCommand.refreshWaitFlag,
    ...CoreCommand.inputFlag,
  };

  private review?: Review;

  protected toErrorJson(error: unknown) {
    const answer = super.toErrorJson(error);
    return this.review ? { ...(answer as object), review: this.review } : answer;
  }

  async run(): Promise<unknown> {
    const { flags, argv } = await this.parse(PageUnpublish);
    if (flags.redirects) this.logJson = writeRedirectJson;
    const pages = argv.map(String);
    const input = await this.resolveInput<CoreInput<'channels.unpublish'>>(flags.input, async () => {
      const { site } = await this.siteInput(flags.site);
      return { site, pages, expect: { live: await this.expectedLive(site, flags) } };
    });
    if (input.includeRedirects || input.redirectReview || input.acceptRedirectOmissions || flags.redirects) {
      if (flags.input !== undefined) this.refuseUnasked('For redirects use page IDs and --redirects without --input.');
      return this.withRedirects(input, flags);
    }
    if (!(await this.agreed(flags.yes, `Take ${[input.pages].flat().join(', ')} off live?`))) return null;
    const operation = await this.follow(await this.core.channels.unpublish(input), {
      wait: true,
      waitTimeout: flags['wait-timeout'],
    });
    const noop = resultOf(operation)?.state === 'noop';
    const report = longWriteReport(operation, noop ? 'Nothing to change' : `Unpublished ${pages.join(', ')}`);
    if (!this.jsonEnabled()) for (const line of report.lines) this.log(line);
    process.exitCode = report.exitCode;
    return operation;
  }

  private async withRedirects(
    input: CoreInput<'channels.unpublish'>,
    flags: { yes: boolean; all: boolean; 'accept-omissions': boolean; 'wait-timeout'?: number },
  ) {
    const {
      site,
      pages,
      expect: { live },
    } = input;
    const preview = (await this.core.sites.status({ site })).preview?.site_release;
    if (!preview) this.error('Preview the redirects before taking pages off live.');
    const review = await reviewOf(this.core, { site, pages, expect: { live, preview }, unpublish: true });
    this.review = review;
    if (!this.jsonEnabled()) for (const line of reviewLines(review, flags.all)) this.log(line);
    if (review.omitted && flags.yes && !flags['accept-omissions']) this.refuseUnasked(needsOmissions);
    if (review.omitted && !flags.yes && !this.canAsk) this.refuseUnasked(needsOmissions);
    const action = oneLine(`Take ${pages.join(', ')} off live and publish these redirects`);
    if (!(await this.agreed(flags.yes, reviewQuestion(action, review, true)))) return null;
    const accepted = await this.core.channels.unpublish({ site, pages, ...approval(review) });
    const operation = await this.follow(accepted, { wait: true, waitTimeout: flags['wait-timeout'] });
    const problem = operation.state === 'succeeded' && incomplete(operation, true);
    const noop = operation.state === 'succeeded' && !problem && resultOf(operation)?.state === 'noop';
    const done = noop ? alreadyLive : 'Unpublished pages and published redirects';
    const report = longWriteReport(operation, problem ? 'Operation finished' : done);
    if (!this.jsonEnabled()) {
      for (const line of report.lines) this.log(oneLine(line));
    }
    if (problem) this.say(problem);
    process.exitCode = problem ? 1 : report.exitCode;
    return noop ? { outcome: 'nothing', review, operation } : { review, operation };
  }
}
