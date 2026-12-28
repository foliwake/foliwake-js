// The last step: what is about to be written, checked as the one list it will be, and one question. Then the command
// that sends exactly this list.
import { el, fill, say } from './dom.js';
import { counted, inGroup } from './texts.js';
import { sidesOf, viewerOf } from './viewers.js';

const isNew = ({ state }) => state === 'new';

/** What a person should know of the chosen before the list is written. */
function warningsOf(chosen, { pictures }) {
  const silent = chosen.filter((card) => isNew(card) && card.words.alt === null);
  const shared = chosen.filter(({ pages }) => pages !== null && pages.count > 1);
  const there = pictures.filter(({ state }) => state === 'there');
  return [
    ['No alt text, for people who do not see the picture:', silent],
    ['Used on several pages, and replaced on all of them:', shared],
    ['On the site already, so nothing is sent for them:', there],
  ].filter(([, cards]) => cards.length > 0);
}

const namesOf = (cards) => cards.map(({ name }) => name).join(', ');

export class FinishView {
  static id = 'finish';

  constructor(app, main) {
    this.app = app;
    this.main = main;
    this.isAsking = false;
    this.problem = null;
    this.isAgreed = false;
  }

  update() {
    const { state, isOver } = this.app;
    if (state.written !== null) return this.showWritten(state.written);
    const chosen = inGroup(state.cards, 'chosen');
    if (chosen.length === 0) return this.showNothing();
    if (state.proposal !== null) return this.showProposal(chosen, state.proposal);
    this.showChecking();
    if (!this.isAsking && this.problem === null && !isOver) void this.check();
  }

  async check() {
    this.isAsking = true;
    this.problem = null;
    this.isAgreed = false;
    const isChecked = await this.app.attempt('check');
    this.isAsking = false;
    if (isChecked === false) this.problem = 'It could not be checked.';
    if (this.app.view === this) this.update();
  }

  /** `make` is only called for another content, so that a tick, the focus and the pictures stay. */
  draw(id, make) {
    if (this.drawn === id) return;
    this.drawn = id;
    fill(this.main, make());
    this.main.querySelector('h1').focus({ preventScroll: true });
  }

  showNothing() {
    this.draw('nothing', () => [
      el('h1', { tabindex: '-1' }, 'Nothing is chosen yet'),
      el('p', {}, 'The list is made of the drafts you choose.'),
      el('p', {}, el('a', { href: '#' }, 'Back to the overview')),
    ]);
  }

  showChecking() {
    const again = el('button', { class: 'main', onclick: () => void this.check() }, 'Check again');
    const text = this.problem ?? 'Checking what you chose against the site…';
    this.draw(`checking ${this.problem}`, () => [
      el('h1', { tabindex: '-1' }, 'Finish'),
      el('p', { class: 'waiting' }, text),
      this.problem !== null && again,
    ]);
  }

  showProposal(chosen, proposal) {
    const { site, server, runsIn, out } = this.app.about;
    const fresh = chosen.filter(isNew).length;
    const rows = [
      ['Site', `${site} on ${server}`],
      ['Chosen', `${counted(chosen.length, 'draft')}: ${fresh} new, ${chosen.length - fresh} to replace another`],
      ['Not in the list', this.othersText()],
      ['The list', `${out} in ${runsIn}`],
    ];
    this.draw(proposal.id, () => [
      el('h1', { tabindex: '-1' }, `Write the list of ${counted(chosen.length, 'draft')}?`),
      el(
        'dl',
        { class: 'target' },
        rows.flatMap(([name, text]) => [el('dt', {}, name), el('dd', {}, text)]),
      ),
      proposal.isWhole ? this.question(chosen, proposal) : this.refusals(proposal),
      this.gallery(chosen),
    ]);
  }

  othersText() {
    const { cards } = this.app;
    const [undecided, left] = ['undecided', 'left'].map((group) => inGroup(cards, group).length);
    return `${left} left out, ${undecided} undecided`;
  }

  question(chosen, proposal) {
    const { unknownPages } = proposal;
    const write = el('button', { class: 'main' }, 'Write the list');
    write.disabled = unknownPages.length > 0;
    write.addEventListener('click', () => void this.write(proposal, write));
    const agree = el('input', { type: 'checkbox' });
    agree.addEventListener('change', () => (write.disabled = !agree.checked));
    this.agree = agree;
    const warnings = warningsOf(chosen, proposal).map(([what, cards]) => {
      return el('p', { class: 'note' }, el('strong', {}, what), ` ${namesOf(cards)}`);
    });
    return el(
      'section',
      { class: 'question' },
      warnings,
      unknownPages.length > 0 && this.consent(chosen, unknownPages, agree),
      el('p', {}, 'Nothing is sent. This writes the list, and then shows the command that sends it.'),
      el('div', { class: 'row' }, write, el('a', { href: '#' }, 'Back to the overview')),
    );
  }

  consent(chosen, names, agree) {
    const replacing = chosen.filter((card) => !isNew(card)).length;
    const which = names.length === replacing ? 'the pictures that are replaced' : names.join(', ');
    return el(
      'label',
      { class: 'consent' },
      agree,
      el(
        'span',
        {},
        el('strong', {}, 'Replace them although not every page is known. '),
        `More pages than were shown may use ${which}. The command then has --all-pages.`,
      ),
    );
  }

  refusals({ pictures }) {
    const refused = pictures.filter(({ state }) => state === 'refused');
    const rows = refused.map(({ seal, name, why }) => {
      const leave = () => void this.app.attempt('decide', { seal, decision: 'left', shown: [] });
      return el(
        'li',
        {},
        el('strong', {}, name),
        el('span', {}, why),
        el('button', { onclick: leave }, `Leave out ${name}`),
      );
    });
    const lookAgain = () => void this.app.attempt('look');
    const again = el('button', { class: 'main', onclick: lookAgain }, 'Read everything again');
    return el(
      'section',
      { class: 'question' },
      el('h2', {}, `${counted(refused.length, 'chosen draft')} cannot be sent`),
      el('ul', { class: 'refusals' }, rows),
      el('p', {}, 'Leave them out, or read everything again when the reason has gone.'),
      el('div', { class: 'row' }, again, el('a', { href: '#' }, 'Back to the overview')),
    );
  }

  /** All that was chosen once more, small. */
  gallery(chosen) {
    const items = chosen.map((card) => {
      const { url, label } = sidesOf(card).at(-1);
      const { element, ready } = viewerOf(card).open(url, label);
      ready.catch(() => undefined); // it was seen before; the name is beside it
      const open = el('a', { href: `#look/${encodeURIComponent(card.file)}` }, element, el('span', {}, card.name));
      return el('li', {}, open);
    });
    return el('ul', { class: 'gallery' }, items);
  }

  async write({ id, unknownPages }, button) {
    button.disabled = true;
    const allPages = unknownPages.length > 0 && this.agree.checked;
    const isWritten = await this.app.attempt('write', { proposal: id, allPages });
    if (isWritten === false) button.disabled = false;
  }

  showWritten({ file, digest, command, count }) {
    const { runsIn } = this.app.about;
    const code = el('code', { tabindex: '0' }, command);
    const copy = el('button', { class: 'main' }, 'Copy the command');
    copy.addEventListener('click', async () => {
      await navigator.clipboard.writeText(command);
      copy.textContent = 'Copied';
      say('The command is copied.');
    });
    this.draw('written', () => [
      el('h1', { tabindex: '-1' }, `The list of ${counted(count, 'draft')} is written`),
      el('p', {}, `Nothing was sent yet. The list is ${file} in ${runsIn}. This command, run there, sends it:`),
      command === null
        ? el('p', { class: 'note' }, 'The command has characters that a terminal is not given: use a plainer path.')
        : el('div', { class: 'command' }, code, copy),
      el('p', { class: 'small' }, `SHA-256 of the list: `, el('code', {}, digest)),
      el('p', { class: 'small' }, 'The number names this very list. It does not prove who approved it.'),
      el('p', {}, 'The review is over. You can close this page.'),
    ]);
  }

  press() {
    return false;
  }

  close() {}
}
