// Versions as npm writes them (`1.2.3`, `1.2.3-beta.1`): just enough of semver to tell which of two is newer.
// Build metadata (`+…`) is ignored, as semver says.

export interface Version {
  major: number;
  minor: number;
  patch: number;
  /** The dot-separated identifiers after `-`; empty for a release. */
  prerelease: string[];
}

const VERSION_PATTERN = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

/** The version in `text`, or null when it is not one. */
export function parseVersion(text: string): Version | null {
  const match = VERSION_PATTERN.exec(text.trim());
  if (!match) return null;
  const [, major, minor, patch, prerelease] = match;
  return {
    major: Number(major),
    minor: Number(minor),
    patch: Number(patch),
    prerelease: prerelease ? prerelease.split('.') : [],
  };
}

const isNumeric = (identifier: string): boolean => /^\d+$/.test(identifier);

/** semver §11.4: numbers compare as numbers and sort before words; words compare as text. */
function compareIdentifiers(a: string, b: string): number {
  if (isNumeric(a) && isNumeric(b)) return Number(a) - Number(b);
  if (isNumeric(a)) return -1;
  if (isNumeric(b)) return 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

/** A release sorts after its prereleases; otherwise identifier by identifier, the longer list last. */
function comparePrereleases(a: string[], b: string[]): number {
  if (a.length === 0 || b.length === 0) return b.length - a.length;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const order = compareIdentifiers(a[i], b[i]);
    if (order !== 0) return order;
  }
  return a.length - b.length;
}

/** Negative when `a` is older than `b`, positive when newer, 0 when equal. */
export function compareVersions(a: Version, b: Version): number {
  const release = a.major - b.major || a.minor - b.minor || a.patch - b.patch;
  return release || comparePrereleases(a.prerelease, b.prerelease);
}

/**
 * Whether `latest` is an update for someone on `current`: newer by semver. A prerelease is offered only to
 * someone already on a prerelease. False when either is not a version.
 */
export function isUpdate(latest: string, current: string): boolean {
  const next = parseVersion(latest);
  const now = parseVersion(current);
  if (!next || !now) return false;
  if (next.prerelease.length > 0 && now.prerelease.length === 0) return false;
  return compareVersions(next, now) > 0;
}
