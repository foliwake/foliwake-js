// One review: the cards, what was decided on each, and the list that comes of it. It lives in this process, so a page
// that is loaded again, or a second tab, shows the same.
//
// A decision is bound to the seal of its card (cards.ts): the hash and format of the draft, what it replaces and the
// pages. When one of these is another, the seal is another, and the decision is gone.
//
// What the page asks for runs one after the other, the looks and the writing too. Each change names the revision that
// the page had: one that was made on an older state is refused, so no tab overwrites what it did not see.
import { randomBytes } from 'node:crypto';

import { type CheckedEntry, refuseTwice } from '../media/batch-check.js';
import { type BatchEntry, type BatchList, isReplacing } from '../media/batch-list.js';
import type { PreparedBatch } from '../media/batch-prepare.js';
import type { SiteNames } from '../media/site-names.js';
import { type Card, type CardSet, cardsOf, findTwins } from './cards.js';
import { type DraftStates, changedFiles } from './draft-watch.js';
import { ReviewRefusal } from './refusal.js';
import { NO_WORDS, type Words } from './words.js';

export type Decision = 'chosen' | 'left';
export type Side = 'draft' | 'current';

export interface WrittenList {
  file: string;
  /** The SHA-256 of the bytes of the file. */
  digest: string;
  /** Null: it has characters that a terminal is not given. */
  command: string | null;
  count: number;
}

export interface Look {
  prepared: PreparedBatch;
  site: SiteNames;
}

/** What the session needs of the command. */
export interface ReviewPorts {
  /** Looks at the drafts of these names (all without one), the catalog and the pages. None is refused for another. */
  look(names: readonly string[], isAgain: boolean): Promise<Look>;
  draftStates(): DraftStates;
  /** Whether the file still has the bytes and the format of the entry. */
  isStill(file: string, entry: BatchEntry): Promise<boolean>;
  write(list: BatchList, allPages: boolean): Promise<WrittenList>;
  /** Why something failed, in words. */
  explain(error: unknown): Promise<string>;
}

export interface Choosing {
  seal: string;
  decision: Decision | null;
  /** The sides that the page showed, decoded. */
  shown: readonly Side[];
  /** The person said that all pages that show it are meant. */
  severalPages: boolean;
}

/** What is about to be written, for the last question. */
export interface Proposal {
  id: string;
  pictures: { seal: string; name: string; state: CheckedEntry['state']; why: string | null }[];
  isWhole: boolean;
  /** Not every page is known of these: sending them needs a consent of its own. */
  unknownPages: string[];
}

interface Step {
  seal: string;
  before: Decision | null;
}

export type CardState = Omit<Card, 'entry'> & {
  bytes: number | null;
  ext: string | null;
  decision: Decision | null;
  /** It is another draft, or replaces something else, than was shown before. */
  isChanged: boolean;
  /** Its file was changed and is not read again yet. */
  isOutdated: boolean;
  words: Words | null;
};

export interface SessionState {
  /** Grows with every change, so that an older state is not taken for a newer one. */
  revision: number;
  cards: CardState[];
  unchanged: number;
  canUndo: boolean;
  isLooking: boolean;
  problem: string | null;
  proposal: Proposal | null;
  written: WrittenList | null;
}

const SEEN_ANEW = 'It changed since it was shown here: look at it again.';
const STALE = 'Something changed since this page showed it. The page has the new state now: look, and do it again.';

/** What was chosen, as it was found just now. */
interface Confirmed {
  list: BatchList;
  checked: CheckedEntry[];
}

/** So long a look may take before the person is asked; a server that never answers must not hold the review. */
const LOOK_MS = 2 * 60_000;

const byName = (names: readonly string[], more: string): string =>
  names.length === 1 ? `${names[0]} ${more}: look at it again.` : `${names.join(', ')} ${more}: look at them again.`;

export class ReviewSession {
  private readonly id = randomBytes(16).toString('hex');
  private revision = 0;
  private set: CardSet = { cards: [], unchanged: 0 };
  private readonly decisions = new Map<string, Decision>();
  private readonly words = new Map<string, Words>();
  /** By seal, the sides whose bytes this process handed out. */
  private readonly handedOut = new Map<string, Set<Side>>();
  /** Seals of drafts that are other files by now. */
  private readonly outdated = new Set<string>();
  /** The last seal of each file, and the files whose seal is another one that nobody decided on yet. */
  private readonly lastSeals = new Map<string, string>();
  private readonly changed = new Set<string>();
  private steps: Step[] = [];
  private proposal: Proposal | null = null;
  private written: WrittenList | null = null;
  private writing: Promise<WrittenList> | null = null;
  private isOver = false;
  private problem: string | null = null;
  private isLooking = false;
  private states: DraftStates = new Map();
  private needsLook = false;
  /** Looks, checks and the writing, one after the other. */
  private work: Promise<unknown> = Promise.resolve();
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly ports: ReviewPorts,
    private readonly names: readonly string[],
    private readonly lookMs = LOOK_MS,
  ) {}

  /** The first look. Its failure is the command's. */
  async start(): Promise<void> {
    await this.takeLook(false);
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  get isEmpty(): boolean {
    return this.set.cards.length === 0;
  }

  get result(): WrittenList | null {
    return this.written;
  }

  /** Nothing is begun after this. Answers the list when one was written, also at the last moment. */
  async end(): Promise<WrittenList | null> {
    this.isOver = true;
    await this.writing?.catch(() => null);
    return this.written;
  }

  state(): SessionState {
    return {
      revision: this.revision,
      cards: this.set.cards.map((card) => this.stateOf(card)),
      unchanged: this.set.unchanged,
      canUndo: this.lastStep() !== undefined,
      isLooking: this.isLooking,
      problem: this.problem,
      proposal: this.proposal,
      written: this.written,
    };
  }

  /** The card that has the seal now. */
  cardOf(seal: string): Card | null {
    if (this.outdated.has(seal)) return null;
    return this.set.cards.find((card) => card.seal === seal) ?? null;
  }

  /** The bytes of a side went to the page. */
  handOut(seal: string, side: Side): void {
    this.handedOut.set(seal, (this.handedOut.get(seal) ?? new Set<Side>()).add(side));
  }

  decide(seen: number, choosing: Choosing): Promise<void> {
    return this.change(seen, () => {
      const { seal, decision } = choosing;
      const card = this.cardOf(seal);
      if (card === null) throw new ReviewRefusal('changed', SEEN_ANEW);
      if (decision === 'chosen') this.requireChoosable(card, choosing);
      const before = this.decisions.get(seal) ?? null;
      if (before === decision) return;
      this.steps.push({ seal, before });
      this.setDecision(seal, decision);
      this.changed.delete(card.file);
      this.touch();
    });
  }

  /** Takes the last decision back. Answers the seal of its card. */
  undo(seen: number): Promise<string> {
    return this.change(seen, () => {
      const step = this.lastStep();
      if (step === undefined) throw new ReviewRefusal('invalid', 'There is nothing to undo.');
      this.steps = this.steps.slice(0, this.steps.indexOf(step));
      this.setDecision(step.seal, step.before);
      this.touch();
      return step.seal;
    });
  }

  setWords(seen: number, seal: string, words: Words): Promise<void> {
    return this.change(seen, () => {
      const card = this.cardOf(seal);
      if (card === null) throw new ReviewRefusal('changed', SEEN_ANEW);
      if (card.state !== 'new') throw new ReviewRefusal('invalid', 'Only a new picture gets its words here.');
      this.words.set(card.name, words);
      this.touch();
    });
  }

  /** Looks at everything again: the drafts, the catalog and the pages. */
  lookAgain(): Promise<void> {
    return this.inTurn(async () => {
      this.requireOpen();
      this.isLooking = true;
      this.tell();
      try {
        await this.takeLook(true);
        this.problem = null;
      } catch (error) {
        this.problem = error instanceof ReviewRefusal ? error.message : await this.ports.explain(error);
      } finally {
        this.isLooking = false;
        this.touch();
      }
    });
  }

  /** Called again and again: finds drafts that were changed, and looks again once they stay as they are. */
  watch(): Promise<void> {
    return this.inTurn(async () => {
      if (this.written !== null || this.isOver) return;
      const isMoving = await this.findChanged();
      if (isMoving || !this.needsLook) return;
      this.needsLook = false; // a look that fails is not repeated by itself: the page has a button for it
      this.lookAgain().catch(() => undefined); // only that the review is over: any other failure is shown
    });
  }

  /** Checks what was chosen as the one list it will be, for the last question. */
  propose(seen: number): Promise<void> {
    return this.change(seen, async () => {
      this.proposal = this.proposalOf(await this.confirm());
      this.tell();
    });
  }

  /** Writes the list that was proposed, and nothing else, once it was seen that nothing of it changed. */
  write(seen: number, { proposal: id, allPages }: { proposal: string; allPages: boolean }): Promise<WrittenList> {
    return this.change(seen, async () => {
      if (this.proposal?.id !== id) throw new ReviewRefusal('stale', STALE);
      const { isWhole, unknownPages } = this.proposal;
      if (!isWhole) throw new ReviewRefusal('refused', 'Some of the chosen cannot be sent: leave them out.');
      if (unknownPages.length > 0 && !allPages) {
        throw new ReviewRefusal('unknown-pages', 'Not every page is known: say that they are replaced all the same.');
      }
      const { list } = await this.confirm();
      this.requireOpen(); // it may have been ended meanwhile
      this.writing = this.ports.write(list, unknownPages.length > 0);
      try {
        this.written = await this.attempt(() => this.writing!);
      } finally {
        this.writing = null;
      }
      this.touch();
      return this.written;
    });
  }

  private chosenCards(): Card[] {
    return this.set.cards.filter(({ seal }) => seal !== null && this.decisions.get(seal) === 'chosen');
  }

  /**
   * Looks at the chosen drafts anew, with their catalog items and pages, and makes the list of them. When one is not as
   * it was shown, it is undecided again and shown as it is now, and there is no list.
   */
  private async confirm(): Promise<Confirmed> {
    const chosen = this.chosenCards();
    if (chosen.length === 0) throw new ReviewRefusal('nothing-chosen', 'Nothing is chosen yet.');
    const names = chosen.map(({ name }) => name);
    const { prepared, site } = await this.attempt(() => this.lookInTime(names));
    const now = new Map(cardsOf(this.id, prepared, site, names).cards.map((card) => [card.file, card]));
    const isAsShown = ({ file, seal }: Card): boolean => {
      const found = now.get(file);
      return found?.seal === seal && found?.state !== 'refused' && !this.outdated.has(seal!);
    };
    const others = chosen.filter((card) => !isAsShown(card));
    if (others.length > 0) {
      for (const card of others) this.putAnew(card, now.get(card.file));
      findTwins(this.set.cards);
      this.touch();
      const told = others.map(({ name }) => name);
      throw new ReviewRefusal('changed', byName(told, 'changed since shown here, and is undecided'));
    }
    const checked = prepared.checked.map((each) => ({ ...each, entry: this.withWords(each.entry) }));
    refuseTwice(checked);
    return { list: { ...prepared.list!, pictures: checked.map(({ entry }) => entry) }, checked };
  }

  /** Puts a card in the place of one that is not so any more; `now` undefined: there is no draft of it to send. */
  private putAnew(card: Card, now: Card | undefined): void {
    if (now === undefined) return this.markOutdated(card.seal!);
    this.decisions.delete(card.seal!);
    this.set.cards[this.set.cards.indexOf(card)] = now;
    this.changed.add(card.file);
    if (now.seal !== null) this.lastSeals.set(card.file, now.seal);
  }

  /** A failure of the server or the disk, in the words that the terminal has for it. */
  private async attempt<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      if (error instanceof ReviewRefusal) throw error;
      throw new ReviewRefusal('failed', await this.ports.explain(error));
    }
  }

  private requireOpen(): void {
    if (this.written !== null || this.isOver) throw new ReviewRefusal('ended', 'This review is over.');
  }

  private requireChoosable(card: Card, { shown, severalPages }: Choosing): void {
    const { seal, state, why, current, pages } = card;
    if (state === 'refused') throw new ReviewRefusal('cannot-choose', why ?? 'It cannot be sent.');
    const sides: Side[] = current === null ? ['draft'] : ['draft', 'current'];
    const isSeen = (side: Side): boolean => shown.includes(side) && (this.handedOut.get(seal!)?.has(side) ?? false);
    if (!sides.every(isSeen)) {
      throw new ReviewRefusal('not-seen', 'It can be chosen once this page has shown it, and what it replaces.');
    }
    if (pages?.isShared && !severalPages) {
      throw new ReviewRefusal('several-pages', 'More than one page shows it: say that all of them are meant.');
    }
  }

  private stateOf({ entry, ...card }: Card): CardState {
    const { name, file, seal } = card;
    const isOutdated = seal !== null && this.outdated.has(seal);
    const isNew = entry !== null && !isReplacing(entry);
    return {
      ...card,
      bytes: entry?.bytes ?? null,
      ext: entry?.ext ?? null,
      decision: (seal === null ? undefined : this.decisions.get(seal)) ?? null,
      isChanged: isOutdated || this.changed.has(file),
      isOutdated,
      words: isNew ? (this.words.get(name) ?? NO_WORDS) : null,
    };
  }

  /** The last decision whose card is still the one it was made on. */
  private lastStep(): Step | undefined {
    return this.steps.findLast(({ seal }) => this.cardOf(seal) !== null);
  }

  private setDecision(seal: string, decision: Decision | null): void {
    if (decision === null) this.decisions.delete(seal);
    else this.decisions.set(seal, decision);
  }

  private withWords(entry: BatchEntry): BatchEntry {
    return isReplacing(entry) ? entry : { ...entry, ...this.words.get(entry.name) };
  }

  private proposalOf({ checked }: Confirmed): Proposal {
    const cards = new Map(this.chosenCards().map((card) => [card.name, card]));
    const pictures = checked.map(({ entry: { name }, state, why = null }) => {
      return { seal: cards.get(name)!.seal!, name, state, why };
    });
    const unknown = checked.filter(({ entry }) => isReplacing(entry) && !entry.pages.complete);
    return {
      id: randomBytes(16).toString('hex'),
      pictures,
      isWhole: !checked.some(({ state }) => state === 'refused'),
      unknownPages: unknown.map(({ entry }) => entry.name),
    };
  }

  /** Another look, given up when the server takes too long: a look reads only, so nothing is left half done. */
  private async lookInTime(names: readonly string[]): Promise<Look> {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, reject) => {
      const why = 'The server did not answer in time. Nothing was written and your decisions are kept: try again.';
      timer = setTimeout(() => reject(new ReviewRefusal('failed', why)), this.lookMs);
    });
    try {
      return await Promise.race([this.ports.look(names, true), late]);
    } finally {
      clearTimeout(timer);
    }
  }

  private async takeLook(isAgain: boolean): Promise<void> {
    const states = this.ports.draftStates(); // before the look, so that a change during it is found after it
    const { prepared, site } = await (isAgain ? this.lookInTime(this.names) : this.ports.look(this.names, false));
    this.states = states;
    this.needsLook = false;
    this.set = cardsOf(this.id, prepared, site, this.names);
    this.outdated.clear();
    const seals = new Set(this.set.cards.map(({ seal }) => seal));
    for (const seal of this.decisions.keys()) if (!seals.has(seal)) this.decisions.delete(seal);
    for (const { file, seal } of this.set.cards) this.noteSeal(file, seal);
  }

  private noteSeal(file: string, seal: string | null): void {
    const last = this.lastSeals.get(file);
    if (last !== undefined && last !== seal) this.changed.add(file);
    if (seal !== null) this.lastSeals.set(file, seal);
  }

  /** Marks the drafts that are other files now. Answers whether anything was changed since the last time. */
  private async findChanged(): Promise<boolean> {
    const now = this.ports.draftStates();
    const files = changedFiles(this.states, now);
    this.states = now;
    for (const file of files) await this.reread(file);
    return files.length > 0;
  }

  private async reread(file: string): Promise<void> {
    const card = this.set.cards.find((each) => each.file === file);
    const { entry = null, seal = null } = card ?? {};
    if (entry !== null && (await this.ports.isStill(file, entry))) return;
    this.needsLook = true;
    if (seal !== null) this.markOutdated(seal);
  }

  /** The draft of the card is another file: nothing that was decided on it counts any more. */
  markOutdated(seal: string): void {
    if (this.writing !== null || this.cardOf(seal) === null) return; // what is being written was approved
    this.outdated.add(seal);
    this.decisions.delete(seal);
    this.needsLook = true;
    this.touch();
  }

  /** Something that the list is made of changed: what was proposed is no longer what would be written. */
  private touch(): void {
    this.proposal = null;
    this.tell();
  }

  private tell(): void {
    this.revision += 1;
    for (const listener of this.listeners) listener();
  }

  /** Runs what a page asked for, when it is its turn and the page still has the present state. */
  private change<T>(seen: number, act: () => T | Promise<T>): Promise<T> {
    return this.inTurn(async () => {
      this.requireOpen();
      if (seen !== this.revision) throw new ReviewRefusal('stale', STALE);
      return act();
    });
  }

  private inTurn<T>(task: () => Promise<T>): Promise<T> {
    const done = this.work.then(task);
    this.work = done.catch(() => undefined);
    return done;
  }
}
