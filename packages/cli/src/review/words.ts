// Title, alt text and tags that a person gives a new picture on the page. The rules are those of the list
// (media/word-rules.ts); what the page sent is not trusted to have the right form.
import { isObject } from '../media/field-checks.js';
import type { NewEntry } from '../media/batch-list.js';
import { savedTags, wordProblems } from '../media/word-rules.js';
import { ReviewRefusal } from './refusal.js';

export type Words = Pick<NewEntry, 'title' | 'alt' | 'tags'>;

export const NO_WORDS: Words = { title: null, alt: null, tags: [] };

const malformed = (): ReviewRefusal => new ReviewRefusal('invalid', 'The words are not of the form this review takes.');

const isText = (value: unknown): value is string => typeof value === 'string';

function altOf(value: unknown): Words['alt'] {
  if (value === null || isText(value)) return value;
  if (!isObject(value) || !Object.values(value).every(isText)) throw malformed();
  return Object.keys(value).length === 0 ? null : (value as Record<string, string>);
}

/** The words as the list has them. An empty title is none; an empty alt text says that the picture is decorative. */
export function wordsOf(value: unknown): Words {
  if (!isObject(value)) throw malformed();
  const { title, alt, tags } = value;
  if (!(title === null || isText(title)) || !Array.isArray(tags) || !tags.every(isText)) throw malformed();
  const words: Words = {
    title: title === null || title.trim() === '' ? null : title.trim(),
    alt: altOf(alt),
    tags: savedTags(tags).filter((tag) => tag !== ''),
  };
  const problems = wordProblems(words);
  if (problems.length > 0) throw new ReviewRefusal('words', problems.join('; '));
  return words;
}
