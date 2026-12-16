// `foliwake asset add <file>…` (file-layer §6.3): each file is read and hashed, uploaded unless the site's store has
// it, and only then is `<file>.ptr` written beside it (and the file ignored in git). An interrupted add leaves no
// pointer to a blob the store does not hold.
import { AssetCommand, UsageError } from '../../asset-command.js';
import type { AddedAsset } from '../../files/assets.js';
import type { FilesClient } from '../../files/files-http.js';
import type { Tally } from '../../files/upload.js';

/** A file that was not added; the others go on. */
interface FailedAdd {
  file: string;
  problem: string;
  /** The bytes sent before it failed. */
  sent: number;
}

export default class AssetAdd extends AssetCommand {
  static summary = 'Upload files to the site and put a pointer (<file>.ptr) beside each';

  static description =
    'A pointer stands for a large file in a source: commit the pointer, not the file. The file is always read and ' +
    'hashed again; the pointer is written only after the server said the file is stored. An interrupted upload ' +
    'goes on from the part the server has when the command runs again.';

  static examples = ['<%= config.bin %> asset add content/maps/basemap.mp3'];

  static strict = false;

  static flags = { ...AssetCommand.targetFlags };

  async run(): Promise<unknown> {
    const { argv, flags } = await this.parse(AssetAdd);
    const files = argv as string[];
    if (files.length === 0) throw new UsageError('Name the files to add: `asset add <file>…`.');
    const paths: string[] = [];
    for (const file of files) paths.push(await this.assetPath(file));
    const client = await this.filesClient(flags);
    const added: AddedAsset[] = [];
    const failed: FailedAdd[] = [];
    for (const file of paths) {
      const tally = { sent: 0 };
      try {
        added.push(await this.add(client, file, tally));
      } catch (error) {
        failed.push(await this.failedAdd(error, file, tally));
      }
    }
    this.transfersDone();
    if (failed.length === 0) return { added };
    this.sayDebugHint();
    process.exitCode = 1;
    return { added, failed };
  }

  /** One file failed and the others go on; throws what ends the command. */
  private async failedAdd(error: unknown, file: string, { sent }: Tally): Promise<FailedAdd> {
    const { endsCommand } = await import('../../files/file-end.js');
    if (endsCommand(error)) throw error;
    const problem = await this.sayFailure(error, file);
    if (sent > 0) this.say(`${file}: ${sent} bytes sent.`);
    return { file, problem, sent };
  }

  private async add(client: FilesClient, file: string, tally: Tally): Promise<AddedAsset> {
    const { addAsset, addableFormat } = await import('../../files/assets.js');
    this.currentFile = file;
    const isCheckedWhole = addableFormat(file).validate === 'stream';
    if (isCheckedWhole) this.say(`${file}: not checked on this computer; the server checks the whole file.`);
    const one = await addAsset(client, file, tally);
    const sent = one.sent === 0 ? 'already stored' : `${one.sent} bytes sent`;
    this.log(`${one.pointer}: ${one.sha256.slice(0, 12)}… (${one.bytes} bytes; ${sent})`);
    return one;
  }
}
