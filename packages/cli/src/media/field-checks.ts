// What the fields of a list may be, for lists that a person or another computer wrote.

export type Fields = Record<string, unknown>;
export type Check = (value: unknown) => boolean;

export const isObject = (value: unknown): value is Fields =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
export const isText: Check = (value) => typeof value === 'string';
export const isCount: Check = (value) => Number.isSafeInteger(value) && (value as number) > 0;
export const isLike =
  (pattern: RegExp): Check =>
  (value) =>
    typeof value === 'string' && pattern.test(value);
export const isSha256 = isLike(/^[0-9a-f]{64}$/);
export const isExtension = isLike(/^[a-z0-9]{1,16}$/);
export const isSiteId = isLike(/^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/);
/** A time as `toISOString` writes it. */
export const isMoment = isLike(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
export const isListOf =
  (check: Check): Check =>
  (value) =>
    Array.isArray(value) && value.every(check);

export function isOrigin(value: unknown): boolean {
  if (typeof value !== 'string' || !/^https?:/.test(value)) return false;
  return URL.canParse(value) && new URL(value).origin === value;
}

/** The first field that is missing, wrong or not known; null when there is none. */
export function wrongField(value: Fields, checks: Readonly<Record<string, Check>>): string | null {
  const wrong = Object.keys(checks).find((key) => !Object.hasOwn(value, key) || !checks[key]!(value[key]));
  return wrong ?? Object.keys(value).find((key) => !Object.hasOwn(checks, key)) ?? null;
}
