// Every draft as a card: what it is, what it replaces, and what was decided. A click on a picture opens it large.
import { el, fill } from './dom.js';
import { Seen, nearSight } from './sight.js';
import { GROUPS, counted, decisionText, inGroup, pagesText, stateText } from './texts.js';
import { sidesOf, viewerOf } from './viewers.js';

/** One card. It keeps its pictures as long as they are those of the draft. */
class CardView {
  /** `near` and `seen` are those of the view (sight.js). */
  constructor(app, { near, seen }) {
    this.app = app;
    this.near = near;
    this.seen = seen;
    this.seal = undefined;
    this.pictures = el('button', { class: 'pictures', onclick: () => this.app.look(this.card) });
    this.name = el('h2');
    this.what = el('p', { class: 'what' });
    this.why = el('p', { class: 'why' });
    this.mark = el('p', { class: 'mark' });
    this.choose = el('button', { onclick: () => void this.toggle('chosen') }, 'Choose');
    this.leave = el('button', { onclick: () => void this.toggle('left') }, 'Leave out');
    this.buttons = el('div', { class: 'row' }, this.choose, this.leave);
    const text = el('div', { class: 'text' }, this.name, this.what, this.why, this.mark, this.buttons);
    this.element = el('li', { class: 'card' }, this.pictures, text);
  }

  async toggle(decision) {
    const { card } = this;
    const { revision } = this.app;
    const choice = card.decision === decision ? null : decision;
    await this.app.decide({ card, decision: choice, seen: this.seen.of(card), revision });
  }

  update(card) {
    this.card = card;
    if (this.seal !== card.seal || this.isOutdated !== card.isOutdated) this.showPictures(card);
    const { name, pages, why, twins, decision, state } = card;
    this.element.dataset.decision = state === 'refused' ? 'refused' : (decision ?? 'none');
    this.name.textContent = name;
    this.pictures.setAttribute('aria-label', `Look at ${name}`);
    this.what.textContent = [stateText(card), pages && pagesText(pages)].filter(Boolean).join(' · ');
    const twin = twins.length === 0 ? null : `The same picture as ${twins.join(', ')}: choose one of them.`;
    this.why.textContent = why ?? twin ?? '';
    this.why.hidden = this.why.textContent === '';
    this.mark.textContent = decisionText(card);
    this.showButtons(card);
  }

  showButtons(card) {
    const { decision, state } = card;
    this.buttons.hidden = state === 'refused';
    this.choose.disabled = !this.app.canChoose(card, this.seen.of(card));
    this.leave.disabled = !this.app.canDecide(card);
    this.choose.setAttribute('aria-pressed', String(decision === 'chosen'));
    this.leave.setAttribute('aria-pressed', String(decision === 'left'));
    this.choose.setAttribute('aria-label', `Choose ${card.name}`);
    this.leave.setAttribute('aria-label', `Leave out ${card.name}`);
  }

  /** Empty places; what belongs there is loaded once the card is near. */
  showPictures(card) {
    this.seal = card.seal;
    this.isOutdated = card.isOutdated;
    const sides = sidesOf(card);
    const places = sides.map(({ side }) => el('span', { class: 'side', 'data-side': side }));
    const waiting = card.isOutdated ? 'Changed, reading it again…' : 'Nothing to show';
    fill(this.pictures, sides.length === 0 ? el('span', { class: 'nothing' }, waiting) : places);
    this.pictures.disabled = sides.length === 0;
    this.near.watch(this.element, () => this.load());
  }

  /** The card is near the window. */
  load() {
    const { card } = this;
    const places = [...this.pictures.querySelectorAll('.side')];
    for (const [at, side] of sidesOf(card).entries()) {
      void this.loadSide(card, side, places[at], sidesOf(card).length > 1);
    }
  }

  async loadSide(card, { side, url, label }, place, isOneOfTwo) {
    const { element, ready } = viewerOf(card).open(url, label);
    try {
      await ready;
    } catch (error) {
      return fill(place, el('span', { class: 'nothing' }, error.message));
    }
    const caption = side === 'draft' ? 'Draft' : 'Now';
    fill(place, element, isOneOfTwo && el('span', { class: 'caption' }, caption));
    this.seen.watch(element, card, side, () => this.showButtons(this.card));
  }
}

export class OverviewView {
  static id = 'overview';

  constructor(app, main) {
    this.app = app;
    this.group = 'all';
    this.views = new Map();
    this.near = nearSight();
    this.seen = new Seen();
    this.head = el('div', { class: 'head' });
    this.groups = el('div', { class: 'groups', role: 'group', 'aria-label': 'Which drafts are shown' });
    this.list = el('ul', { class: 'cards' });
    this.empty = el('p', { class: 'waiting' });
    main.append(this.head, this.groups, this.list, this.empty);
    this.title = el('h1', { tabindex: '-1' });
    this.start = el('button', { class: 'main', onclick: () => this.lookAtNext() });
    this.again = el('button', { onclick: () => void app.attempt('look') });
    this.about = el('p', { class: 'about' });
    fill(this.head, el('div', {}, this.title, this.about), el('div', { class: 'row' }, this.again, this.start));
  }

  lookAtNext() {
    const next = this.app.nextUndecided('');
    if (next === null) this.app.go('#finish');
    else this.app.look(next);
  }

  update() {
    const { state, about, isOver } = this.app;
    const { cards, unchanged, isLooking, written } = state;
    const undecided = inGroup(cards, 'undecided').length;
    this.title.textContent = `${counted(cards.length, 'draft')} for ${about.site}`;
    const same = unchanged === 0 ? '' : ` ${counted(unchanged, 'more draft')} the site has already.`;
    this.about.textContent = `On ${about.server}. Nothing is sent from this page.${same}`;
    const isBegun = cards.some(({ decision }) => decision !== null);
    const start = isBegun ? 'Go on looking' : 'Start looking';
    this.start.textContent = undecided === 0 ? 'Finish' : start;
    this.again.textContent = isLooking ? 'Reading…' : 'Read everything again';
    this.again.disabled = isLooking || isOver || written !== null;
    this.showGroups(cards);
    this.showCards(cards);
  }

  showGroups(cards) {
    const buttons = GROUPS.map(({ id, name }) => {
      const choose = () => {
        this.group = id;
        this.update();
        this.groups.querySelector(`[data-group="${id}"]`).focus();
      };
      const pressed = String(this.group === id);
      const count = inGroup(cards, id).length;
      return el('button', { 'aria-pressed': pressed, 'data-group': id, onclick: choose }, `${name} (${count})`);
    });
    // Drawn again only when something is another one, so that the focus stays where it is.
    const texts = buttons.map((button) => button.outerHTML).join('');
    if (texts !== this.groupTexts) fill(this.groups, buttons);
    this.groupTexts = texts;
  }

  /** Cards stay the elements they are, so that no picture is loaded twice. */
  showCards(cards) {
    const files = new Set(cards.map(({ file }) => file));
    for (const [file, view] of this.views) if (!files.has(file)) this.remove(file, view);
    const shown = new Set(inGroup(cards, this.group));
    const active = document.activeElement;
    const held = cards.find((card) => this.views.get(card.file)?.element.contains(active));
    const elements = cards.map((card) => {
      const view = this.views.get(card.file) ?? new CardView(this.app, this);
      this.views.set(card.file, view);
      view.update(card);
      view.element.hidden = !shown.has(card);
      return view.element;
    });
    for (const [at, element] of elements.entries()) {
      if (this.list.children[at] !== element) this.list.insertBefore(element, this.list.children[at] ?? null);
    }
    if (held && !shown.has(held)) this.focusAfter(held, shown);
    this.empty.textContent = shown.size === 0 ? 'None.' : '';
    this.empty.hidden = shown.size > 0;
  }

  /** The card with the focus is in another group now: the focus goes on to the next one that is shown. */
  focusAfter(card, shown) {
    const { cards } = this.app;
    const at = cards.indexOf(card);
    const next = [...cards.slice(at), ...cards.slice(0, at)].find((each) => shown.has(each));
    const group = this.groups.querySelector(`[data-group="${this.group}"]`);
    (next ? this.views.get(next.file).pictures : group).focus();
  }

  remove(file, view) {
    this.views.delete(file);
    view.element.remove();
  }

  close() {
    this.near.stop();
    this.seen.stop();
  }
}
