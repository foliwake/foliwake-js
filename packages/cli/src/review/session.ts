// One review: the cards, what was decided on each, and the list that comes of it. It lives in this process, so a page
// that is loaded again, or a second tab, shows the same.
//
// A decision is bound to the seal of its card (cards.ts): the hash and format of the draft, what it replaces and the
// pages. When one of these is another, the seal is another, and the decision is gone.
import { randomBytes } from 'node:crypto';

import type { CheckedEntry } from '../media/batch-check.js';
import { type BatchEntry, type BatchList, isReplacing } from '../media/batch-list.js';
import type { PreparedBatch } from '../media/batch-prepare.js';
import type { SiteNames } from '../media/site-names.js';
import { type Card, type CardSet, cardsOf } from './cards.js';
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

/** What the session needs of the command. */
export interface ReviewPorts {
  look(isAgain: boolean): Promise<{ prepared: PreparedBatch; site: SiteNames }>;
  draftStates(): DraftStates;
  /** Whether the file still has the bytes and the format of the entry. */
  isStill(file: string, entry: BatchEntry): Promise<boolean>;
  /** Checks the entries as one list. */
  check(entries: readonly BatchEntry[]): Promise<CheckedEntry[]>;
  write(list: BatchList, allPages: boolean): Promise<WrittenList>;
  /** Why something failed, in words. */
  explain(error: unknown): Promise<string>;
}

export interface Choosing {
  seal: string;
  decision: Decision | null;
  /** The sides that the page showed, decoded. */
  shown: readonly Side[];
  /** The person said that all of the several pages are meant. */
  severalPages: boolean;
}

/** What is about to be written, for the last question. */
export interface Proposal {
  id: string;
  pictures: { seal: string; name: string; state: CheckedEntry['state']; why: string | null; notes: string[] }[];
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

const usesUnknown = ({ entry, usage }: CheckedEntry): boolean =>
  isReplacing(entry) && !(usage?.complete && entry.pages.complete);

export class ReviewSession {
  private readonly id = randomBytes(16).toString('hex');
  private revision = 0;
  private set: CardSet = { cards: [], unchanged: 0 };
  private list: BatchList | null = null;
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
  private proposal: { shown: Proposal; list: BatchList } | null = null;
  private written: WrittenList | null = null;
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

  state(): SessionState {
    return {
      revision: this.revision,
      cards: this.set.cards.map((card) => this.stateOf(card)),
      unchanged: this.set.unchanged,
      canUndo: this.lastStep() !== undefined,
      isLooking: this.isLooking,
      problem: this.problem,
      proposal: this.proposal?.shown ?? null,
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

  decide(choosing: Choosing): void {
    this.requireOpen();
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
  }

  /** Takes the last decision back. Answers the seal of its card. */
  undo(): string {
    this.requireOpen();
    const step = this.lastStep();
    if (step === undefined) throw new ReviewRefusal('invalid', 'There is nothing to undo.');
    this.steps = this.steps.slice(0, this.steps.indexOf(step));
    this.setDecision(step.seal, step.before);
    this.touch();
    return step.seal;
  }

  setWords(seal: string, words: Words): void {
    this.requireOpen();
    const card = this.cardOf(seal);
    if (card === null) throw new ReviewRefusal('changed', SEEN_ANEW);
    if (card.state !== 'new') throw new ReviewRefusal('invalid', 'Only a new picture gets its words here.');
    this.words.set(card.name, words);
    this.touch();
  }

  /** Looks at everything again: the drafts, the catalog and the pages. */
  lookAgain(): Promise<void> {
    this.requireOpen();
    return this.inTurn(async () => {
      this.isLooking = true;
      this.tell();
      try {
        await this.takeLook(true);
        this.problem = null;
      } catch (error) {
        this.problem = await this.ports.explain(error);
      } finally {
        this.isLooking = false;
        this.touch();
      }
    });
  }

  /** Called again and again: finds drafts that were changed, and looks again once they stay as they are. */
  watch(): Promise<void> {
    return this.inTurn(async () => {
      if (this.written !== null) return;
      const isMoving = await this.findChanged();
      if (isMoving || !this.needsLook) return;
      this.needsLook = false; // a look that fails is not repeated by itself: the page has a button for it
      void this.lookAgain();
    });
  }

  /** Checks what was chosen as the one list it will be, for the last question. */
  propose(): Promise<void> {
    this.requireOpen();
    return this.inTurn(async () => {
      await this.findChanged();
      const { revision } = this;
      const entries = this.chosenEntries();
      if (entries.length === 0) throw new ReviewRefusal('nothing-chosen', 'Nothing is chosen yet.');
      const checked = await this.attempt(() => this.ports.check(entries));
      if (this.revision !== revision) throw new ReviewRefusal('changed', 'Something changed meanwhile: check again.');
      this.proposal = this.proposalOf(entries, checked);
      this.tell();
    });
  }

  /** Writes the list that was proposed, and nothing else. */
  write({ proposal: id, allPages }: { proposal: string; allPages: boolean }): Promise<WrittenList> {
    this.requireOpen();
    return this.inTurn(async () => {
      this.requireOpen();
      await this.findChanged();
      const { proposal } = this;
      if (proposal === null || proposal.shown.id !== id) {
        throw new ReviewRefusal('changed', 'Something changed since the last check: check again.');
      }
      const { isWhole, unknownPages } = proposal.shown;
      if (!isWhole) throw new ReviewRefusal('refused', 'Some of the chosen cannot be sent: leave them out.');
      if (unknownPages.length > 0 && !allPages) {
        throw new ReviewRefusal('unknown-pages', 'Not every page is known: say that they are replaced all the same.');
      }
      this.written = await this.attempt(() => this.ports.write(proposal.list, unknownPages.length > 0));
      this.touch();
      return this.written;
    });
  }

  /** A failure of the server or the disk, in the words that the terminal has for it. */
  private async attempt<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      throw new ReviewRefusal('failed', await this.ports.explain(error));
    }
  }

  private requireOpen(): void {
    if (this.written !== null) throw new ReviewRefusal('ended', 'The list is written, and this review is over.');
  }

  private requireChoosable(card: Card, { shown, severalPages }: Choosing): void {
    const { seal, state, why, current, pages } = card;
    if (state === 'refused') throw new ReviewRefusal('cannot-choose', why ?? 'It cannot be sent.');
    const sides: Side[] = current === null ? ['draft'] : ['draft', 'current'];
    const isSeen = (side: Side): boolean => shown.includes(side) && (this.handedOut.get(seal!)?.has(side) ?? false);
    if (!sides.every(isSeen)) {
      throw new ReviewRefusal('not-seen', 'It can be chosen once this page has shown it, and what it replaces.');
    }
    if (pages !== null && pages.count > 1 && !severalPages) {
      throw new ReviewRefusal('several-pages', `It is used on ${pages.count} pages: say that all of them are meant.`);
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

  private chosenEntries(): BatchEntry[] {
    const chosen = this.set.cards.filter(({ seal }) => seal !== null && this.decisions.get(seal) === 'chosen');
    return chosen.map(({ name, entry }) => {
      const words = isReplacing(entry!) ? undefined : this.words.get(name);
      return { ...entry!, ...words } as BatchEntry;
    });
  }

  private proposalOf(entries: BatchEntry[], checked: readonly CheckedEntry[]) {
    const sealOf = (name: string): string => this.set.cards.find((card) => card.entry?.name === name)!.seal!;
    const pictures = checked.map(({ entry: { name }, state, why = null, notes }) => {
      return { seal: sealOf(name), name, state, why, notes };
    });
    const shown: Proposal = {
      id: randomBytes(16).toString('hex'),
      pictures,
      isWhole: !checked.some(({ state }) => state === 'refused'),
      unknownPages: checked.filter(usesUnknown).map(({ entry }) => entry.name),
    };
    return { shown, list: { ...this.list!, pictures: entries } };
  }

  private async takeLook(isAgain: boolean): Promise<void> {
    const states = this.ports.draftStates(); // before the look, so that a change during it is found after it
    const { prepared, site } = await this.ports.look(isAgain);
    this.states = states;
    this.needsLook = false;
    this.list = prepared.list;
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
    if (this.cardOf(seal) === null) return;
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

  private inTurn<T>(task: () => Promise<T>): Promise<T> {
    const done = this.work.then(task);
    this.work = done.catch(() => undefined);
    return done;
  }
}
