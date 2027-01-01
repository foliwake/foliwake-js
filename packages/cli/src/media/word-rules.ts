// What the media catalog takes as the words of a picture, asked here before anything is sent: `media.createPlan` is not
// told the words, so the server would refuse them only when other pictures are saved already.
//
// The numbers and the pattern are those of `media.create` in the engine (foliwake/foliwake, src/core/media/schemas.ts:
// `title`, `alt`, `tags`, `language`). The core contract does not export them, so they are kept in step by hand, here
// and nowhere else.
import type { NewEntry } from './batch-list.js';

const TEXT_MAX = 2000;
const TAGS_MAX = 100;
const TAG_CHARS_MAX = 100;
const LANGUAGE = /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/;

/** The engine counts whole characters (code points): an emoji is one, though JavaScript stores it as two. */
const charactersIn = (text: string): number => [...text].length;

function tooLong(what: string, text: string, max: number): string[] {
  const count = charactersIn(text);
  return count > max ? [`${what} has ${count} characters, at most ${max} are taken`] : [];
}

function titleProblems(title: string | null): string[] {
  if (title === null) return [];
  return title === '' ? ['title is empty'] : tooLong('title', title, TEXT_MAX);
}

function altProblems(alt: NewEntry['alt']): string[] {
  if (alt === null) return [];
  if (typeof alt === 'string') return tooLong('alt', alt, TEXT_MAX);
  return Object.entries(alt).flatMap(([language, text]) => {
    const what = `alt ${JSON.stringify(language)}`;
    const isLanguage = LANGUAGE.test(language);
    return isLanguage ? tooLong(what, text, TEXT_MAX) : [`${what} is no language (as "en" or "pt-BR")`];
  });
}

/** The server takes the spaces around a tag away. */
export const savedTags = (tags: readonly string[]): string[] => tags.map((tag) => tag.trim());

function tagProblems(tags: readonly string[]): string[] {
  const many = tags.length > TAGS_MAX ? [`tags are ${tags.length}, at most ${TAGS_MAX} are taken`] : [];
  const each = savedTags(tags).flatMap((tag, at) =>
    tag === '' ? [`tag ${at + 1} is empty`] : tooLong(`tag ${at + 1}`, tag, TAG_CHARS_MAX),
  );
  return [...many, ...each];
}

/** Why the server would not take the words of a new picture, each with its field. */
export const wordProblems = ({ title, alt, tags }: Pick<NewEntry, 'title' | 'alt' | 'tags'>): string[] => [
  ...titleProblems(title),
  ...altProblems(alt),
  ...tagProblems(tags),
];
