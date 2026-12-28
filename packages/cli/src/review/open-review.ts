// Puts a review together: what `asset send` prepares, the session on it, and the page. The command says where the
// catalog and the drafts are, and what is printed.
import { sendCommand } from '../media/add-command.js';
import { checkBatch } from '../media/batch-check.js';
import { type BatchEntry, type BatchList, isReplacing, writeBatch } from '../media/batch-list.js';
import { type BatchWork, prepareBatch } from '../media/batch-prepare.js';
import type { DraftFile } from '../media/draft-files.js';
import { readDraft } from '../media/draft-states.js';
import { ALL_PAGES } from '../media/replace-guard.js';
import { askNames } from '../media/site-names.js';
import { draftStates } from './draft-watch.js';
import { CurrentFiles, OtherPicture, draftBytes } from './picture-bytes.js';
import type { PresenceTimes } from './presence.js';
import { ReviewServer } from './review-server.js';
import { type ReviewPorts, ReviewSession, type Side, type WrittenList } from './session.js';

export interface ReviewRequest {
  /** What to work with, the working files read anew each time. */
  freshWork: () => BatchWork;
  names: readonly string[];
  /** The file of the list. */
  out: string;
  port: number;
  times: PresenceTimes;
  explain: (error: unknown) => Promise<string>;
  onStranger: (address: string) => void;
}

/** The command that sends exactly the list with this SHA-256. */
export const commandFor = (out: string, digest: string, { named }: BatchWork, allPages: boolean): string | null =>
  sendCommand('list', out, named, [...(allPages ? [ALL_PAGES] : []), '--approved', digest]);

async function look({ freshWork, names }: ReviewRequest, isAgain: boolean) {
  const work = freshWork();
  const prepared = await prepareBatch(work, names, { isAgain, isOneList: false });
  const replacing = (prepared.list?.pictures ?? []).filter(isReplacing).map(({ name }) => name);
  return { prepared, site: (await askNames(work.catalog, replacing)).names };
}

async function write({ freshWork, out }: ReviewRequest, list: BatchList, allPages: boolean): Promise<WrittenList> {
  const digest = await writeBatch(out, list);
  return { file: out, digest, command: commandFor(out, digest, freshWork(), allPages), count: list.pictures.length };
}

function portsOf(request: ReviewRequest): ReviewPorts {
  const { folder } = request.freshWork();
  const isStill = async (file: string, { sha256, ext }: BatchEntry): Promise<boolean> => {
    const draft: DraftFile = { file, name: null, problem: null };
    const picture = await readDraft(folder, draft);
    return typeof picture !== 'string' && picture.sha256 === sha256 && picture.ext === ext;
  };
  return {
    look: (isAgain) => look(request, isAgain),
    draftStates: () => draftStates(folder),
    isStill,
    check: (entries) => checkBatch(request.freshWork().context, entries),
    write: (list, allPages) => write(request, list, allPages),
    explain: request.explain,
  };
}

/** The bytes of each side of a card, as the card was made with them. */
function sidesOf(request: ReviewRequest, session: ReviewSession) {
  const { folder, catalog } = request.freshWork();
  const currentFiles = new CurrentFiles(catalog.files);

  async function draft(seal: string, file: string, sha256: string): Promise<Buffer> {
    try {
      return await draftBytes(folder, file, sha256);
    } catch (error) {
      if (error instanceof OtherPicture) session.markOutdated(seal);
      throw error;
    }
  }

  return async (seal: string, side: Side): Promise<Buffer> => {
    const card = session.cardOf(seal);
    if (card === null || card.entry === null) throw new OtherPicture('It changed since it was shown here');
    if (side === 'draft') return draft(seal, card.file, card.entry.sha256);
    if (card.current === null) throw new OtherPicture('It replaces nothing');
    return currentFiles.bytesOf(card.current).catch(async (error: unknown) => {
      throw error instanceof OtherPicture ? error : new OtherPicture(await request.explain(error));
    });
  };
}

/** The review, looked at once; its page is not served yet. */
export async function openSession(request: ReviewRequest): Promise<ReviewSession> {
  const session = new ReviewSession(portsOf(request), request.names);
  await session.start();
  return session;
}

export function serveReview(request: ReviewRequest, session: ReviewSession): Promise<ReviewServer> {
  const { catalog, folder } = request.freshWork();
  const { origin: server, site } = catalog.files;
  return ReviewServer.start({
    session,
    about: { site, server, runsIn: process.cwd(), drafts: folder.shown, out: request.out },
    bytesOf: sidesOf(request, session),
    port: request.port,
    times: request.times,
    onStranger: request.onStranger,
  });
}
