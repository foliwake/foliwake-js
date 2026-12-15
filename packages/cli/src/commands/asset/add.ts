// `foliwake asset add <file>…` (file-layer §6.3): each file is read and hashed, uploaded unless the site's store has
// it, and only then is `<file>.ptr` written beside it (and the file ignored in git). An interrupted add leaves no
// pointer to a blob the store does not hold.
import { AssetCommand, UsageError } from '../../asset-command.js';
import type { AddedAsset } from '../../files/assets.js';
import type { FilesClient } from '../../files/files-http.js';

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
    for (const file of paths) added.push(await this.add(client, file));
    this.transfersDone();
    return { added };
  }

  private async add(client: FilesClient, file: string): Promise<AddedAsset> {
    const { addAsset, addableFormat } = await import('../../files/assets.js');
    this.currentFile = file;
    const isCheckedWhole = addableFormat(file).validate === 'stream';
    if (isCheckedWhole) this.say(`${file}: not checked on this computer; the server checks the whole file.`);
    const one = await addAsset(client, file);
    const sent = one.sent === 0 ? 'already stored' : `${one.sent} bytes sent`;
    this.log(`${one.pointer}: ${one.sha256.slice(0, 12)}… (${one.bytes} bytes; ${sent})`);
    return one;
  }
}
