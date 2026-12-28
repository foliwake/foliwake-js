// Title, alt text and tags of a new picture. They are saved as they are typed; the command says what it does not take.
import { el, fill } from './dom.js';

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

export class WordsForm {
  /** `save(words)` answers false when they were not taken. */
  constructor(words, save) {
    this.save = save;
    this.timer = undefined;
    /** How often something was typed, and how much of it is saved. */
    this.edits = 0;
    this.savedEdits = 0;
    /** The saving that runs, if one does; the next one waits for it. */
    this.saving = Promise.resolve(true);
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

  /** Saves what is not saved yet, after a saving that runs. Answers false when something was not taken. */
  flush() {
    clearTimeout(this.timer);
    this.saving = this.saving.then(() => this.saveRest());
    return this.saving;
  }

  async saveRest() {
    if (!this.isDirty) return true;
    const { edits } = this;
    const isSaved = (await this.save(this.words())) !== false;
    if (isSaved) this.savedEdits = edits;
    return isSaved;
  }
}
