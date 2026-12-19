// The flags of `site move-storage` that name the new storage, and the target they make. Keys are named by
// their environment variables on the server; their values never pass through the CLI.
import { Flags } from '@oclif/core';

import type { StorageTarget } from './core-types.js';

const KINDS = ['local', 'r2', 's3', 'other'] as const;
type Kind = (typeof KINDS)[number];

export const targetFlags = {
  to: Flags.string({
    options: [...KINDS],
    description:
      "the new storage: local (this server's disk), r2 (Cloudflare R2), s3 (Amazon S3), other (S3-compatible)",
  }),
  'account-id': Flags.string({ description: 'r2: the Cloudflare account ID (32 hex characters)' }),
  bucket: Flags.string({ description: 'r2, s3, other: the bucket, empty, used by no other site' }),
  region: Flags.string({ description: 's3, other: the region (for example eu-central-1)' }),
  endpoint: Flags.string({ description: 'other: the S3 endpoint URL' }),
  'access-key-env': Flags.string({
    description: 'r2, s3, other: the NAME of the server environment variable that holds the access key ID',
  }),
  'secret-key-env': Flags.string({
    description: 'r2, s3, other: the NAME of the server environment variable that holds the secret key',
  }),
};

export type TargetFlags = {
  to?: string | undefined;
  'account-id'?: string | undefined;
  bucket?: string | undefined;
  region?: string | undefined;
  endpoint?: string | undefined;
  'access-key-env'?: string | undefined;
  'secret-key-env'?: string | undefined;
};

type FieldFlag = Exclude<keyof TargetFlags, 'to'>;

const KEY_FLAGS: readonly FieldFlag[] = ['bucket', 'access-key-env', 'secret-key-env'];

/** The flags each kind needs; any other field flag does not apply to it. */
const NEEDED: Record<Kind, readonly FieldFlag[]> = {
  local: [],
  r2: ['account-id', ...KEY_FLAGS],
  s3: ['region', ...KEY_FLAGS],
  other: ['endpoint', 'region', ...KEY_FLAGS],
};

const FIELD_FLAGS: readonly FieldFlag[] = ['account-id', 'region', 'endpoint', ...KEY_FLAGS];

const named = (names: readonly string[]) => names.map((name) => `--${name}`).join(', ');

/** Why the flags do not name storage of `kind`: a flag it needs is missing, or one it does not take is given. */
function flagProblem(kind: Kind, flags: TargetFlags): string | null {
  const missing = NEEDED[kind].filter((name) => flags[name] === undefined);
  if (missing.length > 0) return `--to ${kind} needs ${named(missing)}.`;
  const stray = FIELD_FLAGS.filter((name) => flags[name] !== undefined && !NEEDED[kind].includes(name));
  if (stray.length > 0) return `${named(stray)} does not apply to --to ${kind}.`;
  return null;
}

function targetOfKind(kind: Kind, flags: Required<TargetFlags>): StorageTarget {
  const keys = { bucket: flags.bucket, keyIdEnv: flags['access-key-env'], secretEnv: flags['secret-key-env'] };
  if (kind === 'r2') return { kind, accountId: flags['account-id'], ...keys };
  if (kind === 's3') return { kind, region: flags.region, ...keys };
  if (kind === 'other') return { kind, endpoint: flags.endpoint, region: flags.region, ...keys };
  return { kind: 'local' };
}

/** The new storage `--to` and its flags name, or why they do not. The server checks the values themselves. */
export function targetFromFlags(flags: TargetFlags): { target: StorageTarget } | { problem: string } {
  const kind = KINDS.find((candidate) => candidate === flags.to);
  if (kind === undefined) return { problem: `--to takes ${KINDS.join(', ')}.` };
  const problem = flagProblem(kind, flags);
  if (problem !== null) return { problem };
  return { target: targetOfKind(kind, flags as Required<TargetFlags>) };
}

/** Whether any flag that names new storage is given (they do not go with --back, --resume or --stop). */
export function namesTarget(flags: TargetFlags): boolean {
  return flags.to !== undefined || FIELD_FLAGS.some((name) => flags[name] !== undefined);
}
