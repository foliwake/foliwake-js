// `foliwake asset review`: a page on this computer where a person looks at the draft pictures and chooses. It writes
// the list that `asset send --list` takes, and prints the command for it. It sends nothing itself.
import { Args, Flags } from '@oclif/core';

import { UsageError } from '../../asset-command.js';
import { BatchCommand, draftNames } from '../../batch-command.js';
import { takeInterrupt } from '../../files/interrupt.js';
import type { NamedTarget } from '../../media/add-command.js';
import { existing } from '../../media/batch-list.js';
import type { BatchWork } from '../../media/batch-prepare.js';
import { infoOf } from '../../media/plain-file.js';
import { pictures } from '../../render/batch.js';
import { type ReviewRequest, openSession, serveReview } from '../../review/open-review.js';
import { PRESENCE_TIMES } from '../../review/presence.js';
import type { ReviewEnd, ReviewServer } from '../../review/review-server.js';
import type { ReviewSession, WrittenList } from '../../review/session.js';
import { untilEnded } from '../../review/until-ended.js';
import { openBrowser } from '../../settings.js';

interface ReviewReport {
  site: string;
  server: string;
  /** The file of the list; null: none was written. */
  list: string | null;
  /** The SHA-256 of the bytes of the list. */
  digest?: string;
  /** What sends exactly this list; null: it has characters that a terminal is not given. */
  command?: string | null;
  /** How many pictures the list has. */
  pictures?: number;
}

const ENDS: Readonly<Record<Exclude<ReviewEnd, 'written'>, string>> = {
  closed: 'The page was closed, so the review ended. No list was written.',
  'never-opened': 'Nobody opened the page, so the review ended. No list was written.',
  interrupted: 'The review ended. No list was written.',
};

export default class AssetReview extends BatchCommand {
  /** Aborted when the review ended: nothing that still runs or waits is of use then. */
  private readonly ending = new AbortController();

  static summary = 'Look at the draft pictures in your browser, choose, and get the list that `asset send` takes';

  static description =
    'Opens a page on this computer with every draft that `asset send` would list, beside the version it replaces. ' +
    'Choose what is good; the page then writes the same list as `asset send --save` and shows the command that sends ' +
    'exactly this list. The page sends nothing and asks nobody but this command. The command ends when the list is ' +
    'written, with Ctrl-C, or five minutes after the page was closed. Exits 1 when no list was written.';

  static examples = [
    '<%= config.bin %> asset review',
    '<%= config.bin %> asset review signs/left-arm signs/stop --out signs.json',
  ];

  static strict = false;

  static args = {
    names: Args.string({ description: 'the names of the drafts (default: all new or different ones)' }),
  };

  static flags = {
    ...BatchCommand.draftsFlags,
    out: Flags.string({ description: 'write the list to this new file', default: 'batch.json' }),
    port: Flags.integer({ description: 'the port of the page (default: a free one)', min: 1, max: 65535 }),
    open: Flags.boolean({ description: 'open the page in your browser', default: true, allowNo: true }),
  };

  async run(): Promise<ReviewReport> {
    const { argv, flags } = await this.parse(AssetReview);
    const { out, port = 0 } = flags;
    if ((await infoOf(out)) !== null) throw existing(out);
    const request = await this.request(flags, { names: draftNames(argv), out, port });
    const { origin: server, site } = request.freshWork().catalog.files;
    const report: ReviewReport = { site, server, list: null };
    this.report = report;
    const session = await openSession(request);
    if (session.isEmpty) {
      this.log(`No draft in ${request.freshWork().folder.shown} is new or different: there is nothing to review.`);
      process.exitCode = 1;
      return report;
    }
    const page = await this.served(serveReview(request, session), port);
    const how = await this.waitForEnd(page, session, flags.open);
    if (how === 'written' || session.result !== null) return this.sayWritten(report, session.result!);
    this.log(ENDS[how]);
    process.exitCode = 1;
    return report;
  }

  private async request(
    flags: NamedTarget,
    asked: Pick<ReviewRequest, 'names' | 'out' | 'port'>,
  ): Promise<ReviewRequest> {
    const work = await this.work(flags, true); // a page that is not known is asked about on the page
    const { folder } = work;
    const catalog = untilEnded(work.catalog, this.ending.signal);
    const freshWork = (): BatchWork => {
      const context = { ...this.contextOf(catalog, folder, flags.config, true), lookedAt: new Map() };
      return { ...work, catalog, context };
    };
    return {
      ...asked,
      freshWork,
      times: PRESENCE_TIMES,
      explain: async (error) => (this.ending.signal.aborted ? 'the review ended' : this.sayFailure(error, undefined)),
      onStranger: (address) => this.say(`A browser without the address asked for the page. This opens it:\n${address}`),
    };
  }

  private async served(starting: Promise<ReviewServer>, port: number): Promise<ReviewServer> {
    try {
      return await starting;
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      if (code !== 'EADDRINUSE' && code !== 'EACCES') throw error;
      throw new UsageError(`Port ${port} cannot be used (${code}). Leave --port out for a free one.`);
    }
  }

  private async waitForEnd(page: ReviewServer, session: ReviewSession, isOpened: boolean): Promise<ReviewEnd> {
    const release = takeInterrupt(() => page.interrupt());
    try {
      const address = page.newAddress();
      this.say(`The review is at this address, which works once:\n${address}`);
      this.say('It is on this computer only, and sends nothing. Ctrl-C ends it.');
      if (isOpened) openBrowser(address);
      return await page.ended;
    } finally {
      release();
      await session.end();
      this.ending.abort();
      await page.close();
    }
  }

  private sayWritten(report: ReviewReport, { file, digest, command, count }: WrittenList): ReviewReport {
    this.log(`Nothing was sent. The list of ${pictures(count)} is in ${file}.`);
    this.log(`SHA-256 of the list: ${digest}`);
    this.log('It names this very list. It does not prove who approved it.');
    if (command !== null) this.log(`To send it: ${command}`);
    return Object.assign(report, { list: file, digest, command, pictures: count });
  }
}
