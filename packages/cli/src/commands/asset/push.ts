// `foliwake asset push [folder]` (file-layer §6.3, §8.4): every data file over the pointer threshold and every
// pointer whose blob is missing is uploaded from its local copy; then a pointer is written beside each large file.
// Hashes come from the hash cache unless --verify (files/local/hash-cache.ts).
import { Args, Flags } from '@oclif/core';

import { AssetCommand } from '../../asset-command.js';
import type { AssetPush as Pushed } from '../../files/asset-push.js';
import type { AssetOutcome } from '../../files/ensure-blobs.js';
import type { FilesClient } from '../../files/files-api.js';

export default class AssetPush extends AssetCommand {
  static summary = 'Upload the large files and the missing pointed files of a folder; write their pointers';

  static description =
    'Data files larger than --assets-over (256 KiB by default) go by pointer. A file whose size, timestamps and ' +
    'inode are unchanged since it was hashed is not hashed again; --verify hashes every file. A pointer file is ' +
    'written only from bytes read again at that moment, and an upload reads what it sends: both are counted apart.';

  static examples = ['<%= config.bin %> asset push', '<%= config.bin %> asset push content --verify'];

  static args = { folder: Args.string({ description: 'the content folder', default: 'content' }) };

  static flags = {
    ...AssetCommand.targetFlags,
    verify: Flags.boolean({ description: 'read and hash every file; trust no cached hash' }),
    'assets-over': Flags.integer({ description: 'files larger than this many bytes go by pointer', min: 1 }),
  };

  async run(): Promise<unknown> {
    const { args, flags } = await this.parse(AssetPush);
    const { hashCacheTrusted, openHashCache } = await import('../../files/local/hash-cache.js');
    const { pushAssets } = await import('../../files/asset-push.js');
    const { isStored } = await import('../../files/ensure-blobs.js');
    const client = await this.filesClient(flags);
    const cache = await openHashCache({ trust: hashCacheTrusted(process.env, flags.verify ?? false) });
    const options = { cache, thresholdBytes: flags['assets-over'] };
    const pushed = await pushAssets(client, args.folder, options).finally(() => cache.save());
    const stored = pushed.outcomes.filter(isStored);
    await this.sayProblems(client, pushed);
    for (const written of pushed.written) this.log(`wrote ${written}`);
    const counts = `${stored.length} of ${pushed.outcomes.length} file(s) stored`;
    const reads = `${cache.bytesRead()} bytes hashed, ${pushed.reread} read again before writing pointers`;
    this.log(`${counts}; ${pushed.sent} bytes uploaded (read to send them); ${reads}.`);
    if (stored.length < pushed.outcomes.length || pushed.problems.length > 0) process.exitCode = 1;
    return { ...pushed, hashed: cache.bytesRead() };
  }

  /** With --json the answer holds the problems; nothing is printed beside it. */
  private async sayProblems(client: FilesClient, pushed: Pushed): Promise<void> {
    if (this.jsonEnabled()) return;
    const { isStored, outcomeLine } = await import('../../files/ensure-blobs.js');
    const failed = pushed.outcomes.filter((outcome) => !isStored(outcome));
    for (const line of [...failed.map(outcomeLine), ...pushed.problems]) this.say(line);
    for (const hint of await hintsOf(client, failed)) this.say(hint);
  }
}

/** The next steps for the refused files, each once. */
async function hintsOf(client: FilesClient, failed: readonly AssetOutcome[]): Promise<Set<string>> {
  const { refusalHint } = await import('../../asset-refusal.js');
  const hints = new Set<string>();
  for (const { blob, code } of failed) {
    const hint = code === undefined ? null : await refusalHint(client, code, blob.path);
    if (hint !== null) hints.add(hint);
  }
  return hints;
}
