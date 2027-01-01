// The line that stays in sight: how much is left, the way back, and the ways to the overview and the last step.
import { el, fill, keyed } from './dom.js';
import { inGroup } from './texts.js';

const PARTS = ['chosen', 'left', 'undecided'];

export class TopBar {
  constructor(app, element) {
    this.app = app;
    this.waiting = el('strong');
    this.chosen = el('span');
    this.left = el('span');
    this.parts = PARTS.map((name) => el('span', { class: name }));
    this.undo = el('button', { onclick: () => void app.undo() }, keyed('Undo', 'U'));
    this.overview = el('a', { href: '#' }, 'Overview');
    this.finish = el('a', { href: '#finish', class: 'main' });
    fill(
      element,
      el('div', { class: 'counts' }, this.waiting, this.chosen, this.left),
      // At a glance; the numbers beside it say the same.
      el('div', { class: 'progress', 'aria-hidden': 'true' }, this.parts),
      el('nav', { 'aria-label': 'Review' }, this.undo, this.overview, this.finish),
    );
  }

  update() {
    const { cards, canUndo, written } = this.app.state;
    const counts = PARTS.map((name) => inGroup(cards, name).length);
    const [chosen, left, undecided] = counts;
    this.waiting.textContent = undecided === 0 ? 'All decided' : `${undecided} left to decide`;
    this.chosen.textContent = `${chosen} chosen`;
    this.left.textContent = `${left} left out`;
    for (const [at, part] of this.parts.entries()) part.style.flexGrow = String(counts[at]);
    this.undo.disabled = !canUndo || this.app.isOver || written !== null;
    this.finish.textContent = `Finish (${chosen})`;
    this.mark(this.overview, 'overview');
    this.mark(this.finish, 'finish');
  }

  mark(link, place) {
    if (this.app.place === place) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
}
