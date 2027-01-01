// The redirects that a preview changes for the whole site. A server of today may leave them out of its answer: when it
// has no redirect tables, and when it is older than them.
import type { ChannelChanges } from './core-types.js';

type Detail = NonNullable<ChannelChanges['detail']>;

/** Numbers of rows of the redirect table, by source path, as the engine's comparison of releases tells them. */
export interface RedirectChanges {
  added: number;
  removed: number;
  changed: number;
}

const WORDS = ['added', 'removed', 'changed'] as const;

/** What the answer says; null: nothing changes, or it does not say. The contract here does not have the field yet. */
export function redirectChangesIn(detail: Detail): RedirectChanges | null {
  const { redirects } = detail as Detail & { redirects?: RedirectChanges };
  return redirects !== undefined && WORDS.some((word) => redirects[word] > 0) ? redirects : null;
}

/** `2 added, 1 removed`. */
export const redirectsText = (changes: RedirectChanges): string =>
  WORDS.filter((word) => changes[word] > 0)
    .map((word) => `${changes[word]} ${word}`)
    .join(', ');
