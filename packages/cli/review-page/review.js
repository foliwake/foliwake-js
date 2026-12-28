// The page of `foliwake asset review`: which view is open, what the keys do, and the decisions, which the command
// keeps. It asks nobody but the command it came from.
import { Connection, Refused } from './connection.js';
import { el, fill, isTyping, say } from './dom.js';
import { FinishView } from './finish.js';
import { LookView } from './look.js';
import { OverviewView } from './overview.js';
import { inGroup, pagesText, sharedText } from './texts.js';
import { TopBar } from './top.js';
import { sidesOf } from './viewers.js';

const banner = document.getElementById('banner');
const main = document.getElementById('main');

const VIEWS = { look: LookView, finish: FinishView };

/** `#look/<file>`, `#finish`, or the overview. A page that is loaded again opens where it was. */
function routeNow() {
  const [, name, rest = ''] = /^#(\w+)(?:\/(.*))?$/.exec(location.hash) ?? [];
  return { view: VIEWS[name] ?? OverviewView, file: decodeURIComponent(rest) };
}

class App {
  about = null;
  state = null;
  isOver = false;
  view = null;
  isDeciding = false;
  /** The address of the open view. */
  hash = '';
  /** Why the last change was refused. */
  refusal = null;

  constructor() {
    this.top = new TopBar(this, document.getElementById('top'));
    this.connection = new Connection({
      onAbout: (about) => (this.about = about),
      onState: (state) => this.show(state),
      onLost: () => this.tellLost(),
      onOver: () => this.end(),
    });
    window.addEventListener('hashchange', () => void this.follow());
    window.addEventListener('keydown', (event) => this.press(event));
  }

  /** The revision in sight: each change is bound to the one the person acted on. */
  get revision() {
    return this.connection.revision;
  }

  /** Whether the open view is the one that the address names. */
  get isHere() {
    return location.hash === this.hash;
  }

  get cards() {
    return this.state.cards;
  }

  cardOf(file) {
    return this.cards.find((card) => card.file === file) ?? null;
  }

  show(state) {
    this.state = state;
    banner.hidden = state.problem === null;
    if (state.problem !== null) this.tell(`Looking again did not work: ${state.problem}`);
    if (this.view === null) return this.open();
    if (state.written !== null && this.place !== 'finish') return this.go('#finish');
    this.top.update();
    this.view.update();
  }

  /** Whether the open view may be left: all that was typed is saved. Nothing can be saved once the review is over. */
  async mayLeave() {
    const isClosed = this.isOver || this.state?.written !== null;
    return isClosed || (await (this.view?.mayLeave?.() ?? true));
  }

  /** The address is another one. When the view cannot be left, the old one is put back. */
  async follow() {
    if (this.isHere) return;
    if (await this.mayLeave()) this.open();
    else this.moveTo(this.hash);
  }

  /** Another address for the view that is open. */
  moveTo(hash) {
    this.hash = hash;
    history.replaceState(null, '', hash || '#');
  }

  /** Builds the view that the address names. */
  open() {
    this.hash = location.hash;
    const { view: View, file } = routeNow();
    this.view?.close();
    this.view = null;
    fill(main);
    main.className = View.id;
    window.scrollTo(0, 0);
    const view = new View(this, main, file);
    this.view = view;
    view.update();
    main.querySelector('h1')?.focus({ preventScroll: true });
    this.top.update();
  }

  go(hash) {
    if (location.hash === hash) this.open();
    else location.hash = hash;
  }

  look(card) {
    this.go(`#look/${encodeURIComponent(card.file)}`);
  }

  /** The next one that waits for a decision, after `file` and then from the start. */
  nextUndecided(file) {
    const at = this.cards.findIndex((card) => card.file === file);
    const inTurn = [...this.cards.slice(at + 1), ...this.cards.slice(0, Math.max(at, 0))];
    return inGroup(inTurn, 'undecided')[0] ?? null;
  }

  canDecide(card) {
    return !this.isOver && card.state !== 'refused' && !card.isOutdated;
  }

  /** `seen`: the sides that the view had in sight; all that is to be compared has to be among them. */
  canChoose(card, seen) {
    const sides = sidesOf(card);
    return this.canDecide(card) && sides.length > 0 && sides.every(({ side }) => seen.includes(side));
  }

  /** Answers whether it was decided: a person may take it back when several pages are concerned. */
  async decide({ card, decision, seen, revision }) {
    const mayDecide = decision === 'chosen' ? this.canChoose(card, seen) : this.canDecide(card);
    if (this.isDeciding || !mayDecide) return false;
    this.isDeciding = true;
    try {
      const severalPages = decision === 'chosen' && card.pages?.isShared === true;
      if (severalPages && !(await this.askSeveral(card))) return false;
      const choosing = { seal: card.seal, decision, shown: seen, severalPages };
      return await this.attempt('decide', choosing, revision);
    } finally {
      this.isDeciding = false;
    }
  }

  async undo() {
    const { view, revision } = this;
    if (!this.state.canUndo || this.isDeciding || !(await this.mayLeave())) return;
    const { seal } = (await this.attempt('undo', {}, revision)) || {};
    const card = this.cards.find((each) => each.seal === seal);
    if (!card) return;
    say(`Undone for ${card.name}.`);
    if (!(view instanceof LookView) || this.view !== view || !this.isHere) return;
    if (await view.mayMoveFrom(view.card)) view.open(card);
  }

  /** Asks the command for a change; false when it was refused, which is told. */
  async attempt(change, body, revision) {
    try {
      const answer = await this.connection.ask(change, body, revision);
      if (this.state.problem === null) banner.hidden = true;
      return answer;
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      this.refusal = error.message;
      this.tell(error.message);
      return false;
    }
  }

  tell(message) {
    banner.textContent = message;
    banner.hidden = false;
  }

  tellLost() {
    if (!this.isOver) this.tell('The connection to the review was lost. Is it still running in the terminal?');
  }

  /** The command ended. What was written stays in sight. */
  end() {
    this.isOver = true;
    if (this.state?.written === null) this.tell('The review ended in the terminal, and no list was written.');
    if (this.state !== null) this.top.update();
    this.view?.update();
  }

  /** A question of its own, since the picture changes in more than one place. */
  askSeveral({ name, pages }) {
    const textOf = ({ where, title, shared }) =>
      [where, shared === null ? title : sharedText(shared)].filter(Boolean).join(' · ');
    const places = pages.places.map((place) => el('li', {}, textOf(place)));
    const form = el(
      'form',
      { method: 'dialog', class: 'row' },
      el('button', { value: 'yes', class: 'main', autofocus: true }, 'Choose for all pages'),
      el('button', { value: 'no' }, 'Back'),
    );
    const what = el('p', {}, `The draft replaces ${name} wherever it is shown.`);
    const heading = el('h2', { id: 'question' }, pagesText(pages));
    // An element of its own for each question, so that a late event of an earlier one answers nothing.
    const dialog = el(
      'dialog',
      { class: 'ask', 'aria-labelledby': 'question' },
      heading,
      what,
      el('ul', { class: 'places' }, places),
      form,
    );
    document.body.append(dialog);
    dialog.showModal();
    dialog.addEventListener('close', () => dialog.remove());
    // Answered before `close`, which comes a moment after the question has gone: a key pressed meanwhile would be lost.
    return new Promise((resolve) => {
      form.addEventListener('submit', ({ submitter }) => resolve(submitter.value === 'yes'));
      for (const kind of ['cancel', 'close']) dialog.addEventListener(kind, () => resolve(false));
    });
  }

  press(event) {
    const { key, target, repeat, metaKey, ctrlKey, altKey } = event;
    const isAsked = document.querySelector('dialog[open]') !== null;
    if (repeat || metaKey || ctrlKey || altKey || isAsked || isTyping(target) || this.view === null) return;
    const name = key.length === 1 ? key.toLowerCase() : key;
    const isDone = name === 'u' ? (void this.undo(), true) : this.view.press?.(name, target);
    if (isDone) event.preventDefault();
  }

  /** `#…` of the overview or the last step, when it is open. */
  get place() {
    if (this.view instanceof OverviewView) return 'overview';
    return this.view instanceof FinishView ? 'finish' : null;
  }
}

new App();
