// Puts a review together: what `asset send` prepares, the session on it, and the page. The command says where the
// catalog and the drafts are, and what is printed.
import { sendCommand } from '../media/add-command.js';
import { type BatchEntry, type BatchList, isReplacing, writeBatch } from '../media/batch-list.js';
import { type BatchWork, prepareBatch } from '../media/batch-prepare.js';
import type { DraftFile } from '../media/draft-files.js';
import { readDraft } from '../media/draft-states.js';
import { ALL_PAGES } from '../media/replace-guard.js';
import { askNames } from '../media/site-names.js';
import type { CurrentFile } from './cards.js';
import { draftStates } from './draft-watch.js';
import { CurrentFiles, OtherPicture, type SideFile, draftBytes } from './picture-bytes.js';
import type { PresenceTimes } from './presence.js';
import { ReviewServer } from './review-server.js';
import { type Look, type ReviewPorts, ReviewSession, type Side, type WrittenList } from './session.js';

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

async function look({ freshWork }: ReviewRequest, names: readonly string[], isAgain: boolean): Promise<Look> {
  const work = freshWork(); // its context looks at the pages of an item once, so a card and its entry cannot differ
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
    look: (names, isAgain) => look(request, names, isAgain),
    draftStates: () => draftStates(folder),
    isStill,
    write: (list, allPages) => write(request, list, allPages),
    explain: request.explain,
  };
}

/** Each side of a card, as the card was made with it. */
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

  function current(file: CurrentFile): Promise<Buffer> {
    return currentFiles.bytesOf(file).catch(async (error: unknown) => {
      throw error instanceof OtherPicture ? error : new OtherPicture(await request.explain(error));
    });
  }

  return (seal: string, side: Side): SideFile => {
    const { entry = null, file = '', current: shown = null } = session.cardOf(seal) ?? {};
    if (entry === null) throw new OtherPicture('It changed since it was shown here');
    if (side === 'draft') return { bytes: entry.bytes, ext: entry.ext, read: () => draft(seal, file, entry.sha256) };
    if (shown === null) throw new OtherPicture('It replaces nothing');
    return { bytes: shown.bytes, ext: shown.ext, read: () => current(shown) };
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
    sideOf: sidesOf(request, session),
    port: request.port,
    times: request.times,
    onStranger: request.onStranger,
  });
}
