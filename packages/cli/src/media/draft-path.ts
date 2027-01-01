// The one way to a file below the drafts folder, for the listing and for the reading: the rules of the engine's
// src/catalog/local/draft-path.ts (foliwake/foliwake). No step from the folder down may be a link, nor one that the
// folder guards, and only a regular file is read, as it was when it was first looked at (files/held-file.ts).
import { type BigIntStats, lstatSync } from 'node:fs';
import path from 'node:path';

import { HeldFile } from '../files/held-file.js';
import type { DraftStep, DraftsFolder } from '../local-runtime.js';

/** Why a file cannot be read; `at`: the step it is about, as messages name it. */
export type Obstacle = 'gone' | 'link' | 'no-file' | 'changed';

export class DraftUnreachable extends Error {
  constructor(
    readonly why: Obstacle,
    readonly at: string,
  ) {
    super(`${at}: ${why}`);
  }
}

/** What stands at a path itself: a link is not followed. Null: nothing. */
export function standsAt(absolute: string): BigIntStats | null {
  try {
    return lstatSync(absolute, { bigint: true });
  } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) return null;
    throw error;
  }
}

/** The path of `file` below the drafts folder; '' for the folder itself. */
export const belowDrafts = (drafts: DraftStep, file: string): string => file.slice(drafts.shown.length + 1);

/** Where `file`, named as messages name it, is on this computer. */
export const placeOf = (drafts: DraftStep, file: string): string =>
  path.join(drafts.path, ...belowDrafts(drafts, file).split('/'));

/** The steps to `file` that may be no link, `file` last. */
function wayTo(drafts: DraftsFolder, file: string): DraftStep[] {
  const steps = belowDrafts(drafts, file).split('/').filter(Boolean);
  const down = steps.map((_, index): DraftStep => {
    const shown = [drafts.shown, ...steps.slice(0, index + 1)].join('/');
    return { path: placeOf(drafts, shown), shown };
  });
  return [...drafts.guarded, ...down];
}

/** What stands at `file` in the drafts folder; throws when a step of the way is a link, or nothing. */
export function reach(drafts: DraftsFolder, file: string): BigIntStats {
  let info: BigIntStats | null = null;
  for (const step of wayTo(drafts, file)) {
    info = standsAt(step.path);
    if (info === null) throw new DraftUnreachable('gone', step.shown);
    if (info.isSymbolicLink()) throw new DraftUnreachable('link', step.shown);
  }
  return info!;
}

/** The regular file `file` of the drafts folder as it is now, for all that is read of it. */
export const holdDraft = (drafts: DraftsFolder, file: string): Promise<HeldFile> =>
  HeldFile.take({
    place: placeOf(drafts, file),
    look: () => reach(drafts, file),
    refusal: (why) => new DraftUnreachable(why, file),
  });
