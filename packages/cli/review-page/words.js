// Title, alt text and tags of a new picture. They are saved as they are typed; the command says what it does not take.
//
// A form belongs to one draft for good. Whoever goes on waits until nothing in it is unsaved.
import { el, fill } from './dom.js';
import { wordRows } from './texts.js';

const SAVE_AFTER_MS = 600;

const field = (label, input, hint = null) =>
  el('label', { class: 'field' }, el('span', {}, label), input, hint && el('small', {}, hint));

/** One row for a language and its text. */
function languageRow(language, text, onChange) {
  const code = el('input', { class: 'language', 'aria-label': 'Language', placeholder: 'en', value: language });
  const words = el('input', { 'aria-label': 'Alt text in this language', value: text });
  const row = el('div', { class: 'row' }, code, words);
  const remove = () => {
    row.remove();
    onChange();
  };
  row.append(el('button', { type: 'button', 'aria-label': 'Remove this language', onclick: remove }, '×'));
  return row;
}

export const textOf = (words) => JSON.stringify(words);

export class WordsForm {
  /** `save(form, words)` answers false when they were not taken. */
  constructor({ file, seal, words }, save) {
    this.file = file;
    this.seal = seal;
    this.save = save;
    /** The saved words that what is typed here was made from. */
    this.basis = textOf(words);
    /** What another window saved meanwhile. Nothing is saved until the person chose between the two. */
    this.conflict = null;
    this.timer = undefined;
    /** How often something was typed, and how much of it is saved. */
    this.edits = 0;
    this.savedEdits = 0;
    /** The saving that runs; null: none does. */
    this.saving = null;
    const isByLanguage = words.alt !== null && typeof words.alt === 'object';
    this.title = el('input', { value: words.title ?? '' });
    this.tags = el('input', { value: words.tags.join(', ') });
    this.alt = el('textarea', { rows: '2' });
    this.alt.value = isByLanguage ? '' : (words.alt ?? '');
    this.isDecorative = el('input', { type: 'checkbox', checked: words.alt === '' });
    this.byLanguage = el('input', { type: 'checkbox', checked: isByLanguage });
    this.languages = el('div', { class: 'languages' });
    const rows = isByLanguage ? Object.entries(words.alt) : [['', '']];
    for (const [language, text] of rows) this.addLanguage(language, text);
    this.conflictPlace = el('div', { class: 'conflict' });
    this.element = el('form', { class: 'words' });
    this.draw();
    this.element.addEventListener('submit', (event) => event.preventDefault());
    this.element.addEventListener('input', () => this.changed());
    this.element.addEventListener('change', () => void this.flush());
  }

  /** Also while a saving runs: it may still fail. */
  get isDirty() {
    return this.edits !== this.savedEdits;
  }

  addLanguage(language = '', text = '') {
    this.languages.append(languageRow(language, text, () => this.changed()));
  }

  draw() {
    this.altField = field('Alt text', this.alt, 'What the picture shows, for people who do not see it.');
    this.altFields = el(
      'div',
      { class: 'field' },
      el('span', {}, 'Alt text for each language'),
      this.languages,
      el('button', { type: 'button', onclick: () => this.addLanguage() }, 'Add a language'),
    );
    fill(
      this.element,
      this.conflictPlace,
      field('Title', this.title, 'Without one, the last part of the name.'),
      this.altField,
      this.altFields,
      el('label', { class: 'tick' }, this.isDecorative, 'Decorative: it needs no alt text'),
      el('label', { class: 'tick' }, this.byLanguage, 'A text for each language'),
      field('Tags', this.tags, 'Separated by commas.'),
    );
    this.showAlt();
  }

  showAlt() {
    const isNeeded = !this.isDecorative.checked;
    this.altField.hidden = !isNeeded || this.byLanguage.checked;
    this.altFields.hidden = !isNeeded || !this.byLanguage.checked;
    this.byLanguage.disabled = !isNeeded;
  }

  changed() {
    this.showAlt();
    this.edits += 1;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), SAVE_AFTER_MS);
  }

  /** The texts by language; a row without a language is told by the command, not dropped here. */
  altByLanguage() {
    const textsIn = (row) => [...row.querySelectorAll('input')].map(({ value }) => value);
    const rows = [...this.languages.children].map(textsIn);
    return Object.fromEntries(rows.filter(([language, text]) => language.trim() !== '' || text.trim() !== ''));
  }

  altNow() {
    if (this.isDecorative.checked) return '';
    if (this.byLanguage.checked) return this.altByLanguage();
    return this.alt.value.trim() === '' ? null : this.alt.value.trim();
  }

  words() {
    return { title: this.title.value, alt: this.altNow(), tags: this.tags.value.split(',') };
  }

  /** Saves until nothing is left, also what is typed meanwhile. Answers false when something was not taken. */
  flush() {
    clearTimeout(this.timer);
    this.saving ??= this.saveAll().finally(() => (this.saving = null));
    return this.saving;
  }

  async saveAll() {
    while (this.isDirty) {
      const { edits } = this;
      if (!(await this.save(this, this.words()))) return false;
      this.savedEdits = edits;
    }
    return true;
  }

  /** Shows the words of the other window beside what is typed here, and asks which stay. */
  askWhich(theirs, takeTheirs) {
    if (this.conflict === textOf(theirs)) return;
    this.conflict = textOf(theirs);
    const keepMine = () => {
      this.basis = this.conflict;
      this.conflict = null;
      fill(this.conflictPlace);
      void this.flush();
    };
    const rows = wordRows(theirs).flatMap(([name, value]) => [el('dt', {}, name), el('dd', {}, value)]);
    fill(
      this.conflictPlace,
      el('p', { class: 'note' }, 'Another window saved other words for this picture:'),
      el('dl', { class: 'kept' }, rows),
      el(
        'div',
        { class: 'row' },
        el('button', { type: 'button', onclick: keepMine }, 'Save mine'),
        el('button', { type: 'button', onclick: takeTheirs }, 'Take theirs'),
      ),
    );
  }

  /** Nothing is saved from here any more. */
  stop() {
    clearTimeout(this.timer);
  }
}
