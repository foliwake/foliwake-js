// The words that several parts of the page use.

export const counted = (count, what) => `${count} ${what}${count === 1 ? '' : 's'}`;

const UNITS = ['B', 'kB', 'MB'];

/** `2.1 MB`, as the terminal says it. */
export function sizeText(bytes) {
  const unit = bytes < 1000 ? 0 : bytes < 1_000_000 ? 1 : 2;
  return `${(bytes / 1000 ** unit).toFixed(unit === 0 ? 0 : 1)} ${UNITS[unit]}`;
}

export function stateText({ state, current }) {
  if (state === 'refused') return 'Cannot be sent';
  return state === 'new' ? 'New' : `Replaces version ${current.version}`;
}

/** What was decided, as a person would say it. */
export function decisionText({ decision, isChanged, state }) {
  if (state === 'refused') return 'Cannot be sent';
  if (decision === 'chosen') return 'Chosen';
  if (decision === 'left') return 'Left out';
  return isChanged ? 'Changed, look again' : 'Undecided';
}

export function pagesText({ count, isComplete }) {
  if (count === 0) return isComplete ? 'No page uses it' : 'No page found, but not all are known';
  return `Used on ${isComplete ? '' : 'at least '}${counted(count, 'page')}`;
}

/** A header or footer reaches more people than one page does. */
export const sharedText = (shared) => `the site's ${shared}, which other pages show`;

const isWaiting = (card) => card.state !== 'refused' && card.decision === null;

/** The groups of the overview, and which cards are in each. */
export const GROUPS = [
  { id: 'all', name: 'All', has: () => true },
  { id: 'undecided', name: 'Undecided', has: isWaiting },
  { id: 'chosen', name: 'Chosen', has: ({ decision }) => decision === 'chosen' },
  { id: 'left', name: 'Left out', has: ({ decision }) => decision === 'left' },
  { id: 'refused', name: 'Cannot be sent', has: ({ state }) => state === 'refused' },
];

export const inGroup = (cards, id) => cards.filter(GROUPS.find((group) => group.id === id).has);

/** Title, alt text and tags of a picture, each with its name, for people. */
export function wordRows({ title, alt, tags }) {
  const isByLanguage = alt !== null && typeof alt === 'object';
  const alts = isByLanguage
    ? Object.entries(alt).map(([code, text]) => [`Alt text (${code})`, text])
    : [['Alt text', alt]];
  const shown = (value) => (value === null ? 'none' : value === '' ? 'decorative' : value);
  return [['Title', title], ...alts, ['Tags', tags.join(', ') || null]].map(([name, value]) => [name, shown(value)]);
}
