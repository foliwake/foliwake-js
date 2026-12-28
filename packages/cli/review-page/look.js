// One draft large, beside the version it replaces, with all that helps to decide. A decision leads on to the next draft
// that waits for one.
import { el, fill, keyed, outside, say } from './dom.js';
import { Seen } from './sight.js';
import { decisionText, inGroup, pagesText, sharedText, sizeText, stateText } from './texts.js';
import { sidesOf, viewerOf } from './viewers.js';
import { WordsForm } from './words.js';

/** So many drafts that come next are loaded ahead. */
const AHEAD = 2;

/** Sides that are loaded ahead or were just shown: only those near the open card, so that memory stays bounded. */
class LoadedSides {
  sides = new Map();

  get(card, { url, label }) {
    const loaded = this.sides.get(url) ?? viewerOf(card).open(url, label);
    loaded.ready.catch(() => undefined); // told where it is shown
    this.sides.set(url, loaded);
    return loaded;
  }

  /** Loads the sides of these cards, and lets go of all others. */
  keep(cards) {
    const wanted = cards.flatMap((card) => sidesOf(card).map((side) => [card, side]));
    const urls = new Set(wanted.map(([, { url }]) => url));
    for (const url of this.sides.keys()) if (!urls.has(url)) this.sides.delete(url);
    for (const [card, side] of wanted) this.get(card, side);
  }
}

const loaded = new LoadedSides();

/** One side in a frame of its own, which scrolls when the picture is larger. */
class Pane {
  constructor(card, side) {
    this.side = side;
    this.frame = el('div', { class: 'frame', tabindex: '0', role: 'group', 'aria-label': side.title });
    this.facts = el('span', { class: 'facts' }, sizeText(side.bytes));
    const caption = el('figcaption', {}, el('strong', {}, side.title), this.facts);
    this.element = el('figure', { class: 'pane', 'data-side': side.side }, caption, this.frame);
    this.loading = loaded.get(card, side);
  }

  async show(card) {
    fill(this.frame, el('span', { class: 'nothing' }, 'Loading…'));
    try {
      this.what = await this.loading.ready;
    } catch (error) {
      fill(this.frame, el('span', { class: 'nothing' }, `It cannot be shown. ${error.message}`));
      return false;
    }
    const { element } = this.loading;
    element.style.width = '';
    fill(this.frame, element);
    this.facts.textContent = `${viewerOf(card).factsText(this.what)} · ${sizeText(this.side.bytes)}`;
    return true;
  }

  /** One point of the picture on one point of the screen, or as large as the frame. */
  zoom(isActual) {
    this.element.classList.toggle('actual', isActual);
    const { width } = this.what ?? {};
    this.loading.element.style.width = isActual && width ? `${width / devicePixelRatio}px` : '';
  }

  /** Where the middle of the frame is, as parts of the whole. */
  get middle() {
    const { scrollLeft, scrollTop, clientWidth, clientHeight, scrollWidth, scrollHeight } = this.frame;
    return [(scrollLeft + clientWidth / 2) / scrollWidth, (scrollTop + clientHeight / 2) / scrollHeight];
  }

  set middle([across, down]) {
    const { clientWidth, clientHeight, scrollWidth, scrollHeight } = this.frame;
    this.frame.scrollTo(across * scrollWidth - clientWidth / 2, down * scrollHeight - clientHeight / 2);
  }
}

export class LookView {
  static id = 'look';

  constructor(app, main, file) {
    this.app = app;
    this.file = file;
    this.seal = undefined;
    this.panes = [];
    this.isActual = false;
    this.seen = new Seen();
    this.words = null;
    this.title = el('h1', { tabindex: '-1' });
    this.position = el('p', { class: 'position' });
    this.mark = el('p', { class: 'mark' });
    this.stage = el('div', { class: 'stage' });
    this.notes = el('div', { class: 'notes' });
    this.pages = el('section');
    this.wordsPlace = el('section');
    this.choose = el('button', { class: 'choose', onclick: () => void this.decide('chosen') }, keyed('Choose', 'C'));
    this.leave = el('button', { class: 'leave', onclick: () => void this.decide('left') }, keyed('Leave out', 'X'));
    this.zoomer = el('button', { onclick: () => this.zoom(!this.isActual) }, keyed('Actual pixels', 'Z'));
    const back = el('button', { onclick: () => void this.step(-1), 'aria-label': 'Previous draft' }, '←');
    const on = el('button', { onclick: () => void this.step(1), 'aria-label': 'Next draft' }, '→');
    const heading = el('div', { class: 'heading' }, this.title, this.mark, this.position);
    const facts = el('aside', { 'aria-label': 'About this draft' }, heading, this.notes, this.wordsPlace, this.pages);
    const bar = el('div', { class: 'bar' }, el('div', { class: 'row' }, back, on, this.zoomer));
    bar.append(el('div', { class: 'row' }, this.leave, this.choose));
    main.append(this.stage, facts, bar);
  }

  get card() {
    return this.app.cardOf(this.file);
  }

  update() {
    const { card } = this;
    if (card === null) return this.app.go('#');
    if (this.seal !== card.seal || this.isOutdated !== card.isOutdated) this.showCard(card);
    this.refreshWords(card);
    const { cards } = this.app;
    const { decision, state } = card;
    const waiting = inGroup(cards, 'undecided').length;
    this.position.textContent = `${cards.indexOf(card) + 1} of ${cards.length} · ${waiting} undecided`;
    this.mark.textContent = decisionText(card);
    this.mark.dataset.decision = state === 'refused' ? 'refused' : (decision ?? 'none');
    this.choose.setAttribute('aria-pressed', String(decision === 'chosen'));
    this.leave.setAttribute('aria-pressed', String(decision === 'left'));
    this.showButtons();
  }

  showButtons() {
    const { card } = this;
    this.choose.disabled = !this.canChoose(card);
    this.leave.disabled = !this.app.canDecide(card);
  }

  canChoose(card) {
    return this.app.canChoose(card, this.seen.of(card));
  }

  /** Another draft in the view, or the same after its file was changed. */
  showCard(card) {
    this.seal = card.seal;
    this.isOutdated = card.isOutdated;
    this.title.textContent = card.name;
    this.showPages(card);
    this.showWords(card);
    void this.showSides(card);
    this.loadAhead(card);
  }

  loadAhead(card) {
    const { cards } = this.app;
    const at = cards.indexOf(card);
    const next = this.app.nextUndecided(card.file);
    const near = [...cards.slice(Math.max(at - 1, 0), at + 1 + AHEAD), ...(next === null ? [] : [next])];
    loaded.keep(near);
  }

  async showSides(card) {
    this.isActual = false;
    this.seen.stop();
    this.seen = new Seen(); // a draft that is opened again has to be in sight again
    this.zoomer.setAttribute('aria-pressed', 'false');
    const panes = sidesOf(card).map((side) => new Pane(card, side));
    this.panes = panes;
    const waiting = card.isOutdated ? 'The file was changed. Reading it again…' : 'There is nothing to show.';
    fill(this.stage, panes.length === 0 ? el('p', { class: 'nothing' }, waiting) : panes.map(({ element }) => element));
    this.showNotes(card, []);
    const areShown = await Promise.all(panes.map((pane) => pane.show(card)));
    if (this.panes !== panes) return; // another draft is open by now
    for (const [at, { frame, side }] of panes.entries()) {
      if (areShown[at]) this.seen.watch(frame, card, side.side, () => this.showButtons());
    }
    for (const pane of panes) this.follow(pane);
    if (areShown.every(Boolean)) this.compare(card);
  }

  compare(card) {
    const whatOf = (name) => this.panes.find(({ side }) => side.side === name)?.what;
    const [draft, current] = [whatOf('draft'), whatOf('current')];
    if (draft && current) this.showNotes(card, viewerOf(card).differences(draft, current));
  }

  /** Both sides show the same place, and a click goes to the point that was clicked. */
  follow(pane) {
    pane.frame.addEventListener('scroll', () => {
      if (!this.isActual || this.leader !== pane) return;
      for (const other of this.panes) if (other !== pane) other.middle = pane.middle;
    });
    for (const kind of ['pointerenter', 'focus', 'wheel']) {
      pane.frame.addEventListener(kind, () => (this.leader = pane), { passive: true });
    }
    pane.loading.element.onclick = ({ offsetX, offsetY, target }) => {
      const point = [offsetX / target.clientWidth, offsetY / target.clientHeight];
      this.zoom(!this.isActual, point);
    };
  }

  zoom(isActual, point = [0.5, 0.5]) {
    this.isActual = isActual;
    this.zoomer.setAttribute('aria-pressed', String(isActual));
    for (const pane of this.panes) {
      pane.zoom(isActual);
      if (isActual) pane.middle = point;
    }
  }

  showNotes(card, differences) {
    const { why, twins, isChanged, current } = card;
    const told = [
      ...(why === null ? [] : [why]),
      ...(isChanged ? ['It changed since you last saw it.'] : []),
      ...(twins.length === 0 ? [] : [`The same picture as ${twins.join(', ')}: choose one of them.`]),
      ...differences,
    ];
    const words = current === null ? [] : currentWords(current);
    const notes = told.map((note) => el('p', { class: 'note' }, note));
    fill(this.notes, el('p', { class: 'what' }, stateText(card)), notes, words);
  }

  showPages({ pages }) {
    if (pages === null) return fill(this.pages);
    const places = pages.places.map(({ where, title, shared, links }) => {
      const what = shared === null ? title : sharedText(shared);
      const open = links.flatMap(({ channel, url }) => [' ', outside(url, channel)]);
      return el('li', {}, el('span', { class: 'where' }, where), what && ` ${what}`, ...open);
    });
    fill(
      this.pages,
      el('h2', {}, pagesText(pages)),
      el('ul', { class: 'places' }, places),
      !pages.isComplete && el('p', { class: 'note' }, 'Not every page is known. You are asked about this at the end.'),
      pages.notRead.map((line) => el('p', { class: 'small' }, line)),
    );
  }

  showWords(card) {
    const isSameDraft = this.words?.file === card.file && card.words !== null && card.state === 'new';
    if (isSameDraft && this.words.isDirty) return; // only its file changed: what was typed stays
    this.words = null;
    if (card.words === null || card.state !== 'new') return fill(this.wordsPlace);
    this.words = new WordsForm(card.words, (words) => this.saveWords(words));
    this.words.file = card.file;
    this.words.basis = textOf(card.words);
    fill(this.wordsPlace, el('h2', {}, 'Words of the new picture'), this.words.element);
  }

  /** Another window may have saved other words since this form was filled: they are not overwritten unasked. */
  async saveWords(words) {
    const form = this.words;
    const { seal, words: saved } = this.card;
    const isOverwriting = textOf(saved) !== form.basis;
    form.basis = textOf(saved);
    if (isOverwriting) {
      this.app.tell('Another window changed these words meanwhile. What you typed is still here: go on to save it.');
      return false;
    }
    const isSaved = await this.app.attempt('words', { seal, words });
    if (isSaved !== false) form.basis = textOf(this.card.words);
    return isSaved;
  }

  /** Shows words that another window saved, unless something is typed here. */
  refreshWords(card) {
    const form = this.words;
    if (form === null || form.isDirty || card.words === null || form.basis === textOf(card.words)) return;
    this.showWords(card);
  }

  /** The same decision again takes it back. */
  async decide(decision) {
    if (this.isMoving || (decision === 'chosen' && !this.canChoose(this.card))) return;
    this.isMoving = true;
    try {
      if (!(await this.mayLeave())) return;
      const { card } = this;
      const isBack = card.decision === decision;
      if (!(await this.app.decide(card, isBack ? null : decision, this.seen.of(card)))) return;
      if (isBack) return say(`${card.name} is undecided again.`);
      this.goOn(card, decision);
    } finally {
      this.isMoving = false;
    }
  }

  goOn({ name, file }, decision) {
    const next = this.app.nextUndecided(file);
    const done = `${name} is ${decision === 'chosen' ? 'chosen' : 'left out'}.`;
    say(next === null ? `${done} All are decided.` : `${done} Now ${next.name}.`);
    this.open(next);
  }

  /** The view stays, so that a button that was pressed keeps the focus. */
  open(card) {
    if (card === null) return this.app.go('#finish');
    this.file = card.file;
    this.app.moveTo(`#look/${encodeURIComponent(card.file)}`);
    this.update();
  }

  async step(by) {
    if (!(await this.mayLeave())) return;
    const { cards } = this.app;
    const next = cards[(cards.indexOf(this.card) + by + cards.length) % cards.length];
    this.open(next);
    say(`${next.name}, ${decisionText(next)}`);
  }

  press(key, target) {
    const isScrolling = this.isActual && target.closest?.('.frame');
    if (key === 'Escape') this.app.go('#');
    else if (key === 'c') void this.decide('chosen');
    else if (key === 'x') void this.decide('left');
    else if (key === 'z') this.zoom(!this.isActual);
    else if (key === 'ArrowRight' && !isScrolling) void this.step(1);
    else if (key === 'ArrowLeft' && !isScrolling) void this.step(-1);
    else return false;
    return true;
  }

  /** Whether the person may go on: what was typed is saved. A draft that is gone has nothing to save. */
  async mayLeave() {
    return this.words === null || this.card === null || this.words.flush();
  }

  close() {
    this.seen.stop();
    this.panes = [];
  }
}

const textOf = (words) => JSON.stringify(words);

/** What stays as it is when the picture is replaced. */
function currentWords({ title, alt, tags }) {
  const texts = alt === null || typeof alt === 'string' ? [['Alt text', alt]] : languageTexts(alt);
  const rows = [['Title', title], ...texts, ['Tags', tags.join(', ') || null]];
  const shown = (value) => (value === null ? 'none' : value === '' ? 'decorative' : value);
  const list = rows.flatMap(([name, value]) => [el('dt', {}, name), el('dd', {}, shown(value))]);
  return [el('h2', {}, 'Words, which stay as they are'), el('dl', { class: 'kept' }, list)];
}

const languageTexts = (alt) => Object.entries(alt).map(([language, text]) => [`Alt text (${language})`, text]);
