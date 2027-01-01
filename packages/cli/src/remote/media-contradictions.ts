// Answers about the media catalog that a client draws a conclusion from what is not in them: an item that is not named
// is used nowhere, a name without an item is wrong. Such an answer is read strictly, as it comes in: a part that is
// missing, a state that nobody knows or counts that contradict each other are a failure of the server, never "none".
// Fields that a newer server adds are passed over.
import { type Check, type Fields, isExtension, isObject, isText } from '../media/field-checks.js';
import { isItemId, isItemPath } from '../media/names.js';

type Checks = Readonly<Record<string, Check>>;

const isNumber: Check = (value) => Number.isSafeInteger(value) && (value as number) >= 0;
const isNull: Check = (value) => value === null;
const orNull =
  (check: Check): Check =>
  (value) =>
    value === null || check(value);
const isTime: Check = (value) =>
  typeof value === 'string' && /^\d{4}-\d\d-\d\dT/.test(value) && !Number.isNaN(Date.parse(value));
const isId: Check = (value) => typeof value === 'string' && isItemId(value);
const isPath: Check = (value) => typeof value === 'string' && isItemPath(value);

/** The first field that is not as `checks` has it; one that is missing is `undefined`, which no check takes. */
const wrongIn = (value: Fields, checks: Checks): string | null =>
  Object.keys(checks).find((name) => !checks[name]!(value[name])) ?? null;

const hasFields =
  (checks: Checks): Check =>
  (value) =>
    isObject(value) && wrongIn(value, checks) === null;

const isUnique = (values: readonly unknown[]): boolean => new Set(values).size === values.length;

/** What a release says of itself in each state. */
const RELEASES: Readonly<Record<string, Checks>> = {
  read: { release: isText, pages: isNumber },
  none: { release: isNull, pages: isNull },
  unread: { release: isText, pages: isNull },
};

const isRelease: Check = (value) => {
  if (!isObject(value) || typeof value.state !== 'string' || !Object.hasOwn(RELEASES, value.state)) return false;
  return wrongIn(value, RELEASES[value.state]!) === null;
};

const CURRENT: Checks = { n: isNumber, bytes: isNumber, at: isTime };
const ROW: Checks = {
  ...{ id: isId, path: isPath, kind: isText },
  ...{ title: orNull(isText), original: orNull(isExtension), current: hasFields(CURRENT) },
};
const isRow = hasFields(ROW);

const UNUSED: Checks = {
  ...{ live: isRelease, preview: isRelease, catalog: hasFields({ revision: isNumber }) },
  complete: (value) => typeof value === 'boolean',
  ...{ total: orNull(isNumber), bytes: orNull(isNumber) },
  items: (value) => Array.isArray(value) && value.every(isRow) && isUnique(value.map(({ id }) => id)),
};

interface UnusedCounts {
  live: { state: string };
  preview: { state: string };
  complete: boolean;
  total: number | null;
  bytes: number | null;
  items: { current: { bytes: number } }[];
}

/** The first count of `media.unused` that the rest of the answer contradicts. */
function wrongCount({ live, preview, complete, total, bytes, items }: UnusedCounts): string | null {
  const isUnread = live.state === 'unread' || preview.state === 'unread';
  if (isUnread !== (total === null)) return 'total';
  if (isUnread !== (bytes === null)) return 'bytes';
  if (complete && isUnread) return 'complete';
  if (total === null || bytes === null) return items.length > 0 ? 'items' : null;
  if (items.length > total) return 'total';
  if (complete !== (items.length === total)) return 'complete';
  const sum = items.reduce((all, { current }) => all + current.bytes, 0);
  const isSum = complete ? sum === bytes : sum <= bytes;
  return isSum ? null : 'bytes';
}

function wrongUnused(answer: Fields): string | null {
  return wrongIn(answer, UNUSED) ?? wrongCount(answer as unknown as UnusedCounts);
}

/** A name has an item, or `item: null`; `~<id>` has the item of that id. */
const isResolved: Check = (value) => {
  if (!isObject(value) || typeof value.name !== 'string') return false;
  const { name, item } = value;
  if (item === null) return true;
  return isObject(item) && isId(item.id) && (!name.startsWith('~') || name === `~${item.id as string}`);
};

/** A name that was asked twice may have two rows, which say the same. */
function agree(rows: readonly { name: string; item: { id: string } | null }[]): boolean {
  const ids = new Map(rows.map(({ name, item }) => [name, item?.id]));
  return rows.every(({ name, item }) => ids.get(name) === item?.id);
}

const RESOLVED: Checks = {
  names: (value) => Array.isArray(value) && value.every(isResolved) && agree(value),
};

const STRICT: Readonly<Record<string, (answer: Fields) => string | null>> = {
  'media.resolve': (answer) => wrongIn(answer, RESOLVED),
  'media.unused': wrongUnused,
};

/** The first part of the answer that cannot be believed; null when all can, or the procedure is not read so. */
export function contradictionIn(procedure: string, answer: unknown): string | null {
  if (!Object.hasOwn(STRICT, procedure)) return null;
  return isObject(answer) ? STRICT[procedure]!(answer) : 'answer';
}
