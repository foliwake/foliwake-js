// `foliwake asset import`: the work of its plan (import-plan.ts). An item is made under its former names one after the
// other and moved on, its own name last, so that each of them finds it. The import works on items of its own record
// only, and only while they are as it left them: anything else ends the work on that item.
import { createHash } from 'node:crypto';

import { endsCommand } from '../files/file-end.js';
import type { Tally } from '../files/upload.js';
import { type Catalog, type MediaItem, PictureError, applied } from './add-picture.js';
import type { ListedItem } from './export-list.js';
import type { Decision } from './import-plan.js';
import { type ImportRecord, type Left, itemIdOf } from './import-record.js';
import { bytesIn } from './plain-file.js';
import { type MadeRequest, Unanswered, changeOnce, codeOf, newRequestId } from './requests.js';
import { eachOf } from './several.js';
import { toldAsOne } from './transfer-sum.js';

const ITEMS_AT_ONCE = 3;

/** What became of an item with work. */
export interface ImportedItem {
  name: string;
  outcome: 'done' | 'failed' | 'not-tried';
  /** Changes of the catalog that are saved. */
  changes: number;
  /** Bytes sent, also of a picture that was not taken in the end. */
  sent: number;
}

class SomebodyElses extends PictureError {}

const meanwhile = (name: string): PictureError =>
  new SomebodyElses(
    `the site has this picture as ${name} since, by somebody else or by an earlier run that got no answer; ` +
      'that item is left alone.',
  );

/** Whether the name belongs to another item: then the change is not saved, and never will be. */
const isTaken = (error: unknown): boolean =>
  error instanceof SomebodyElses || (!(error instanceof Unanswered) && codeOf(error) === 'CATALOG_NAME_TAKEN');

const touched = (path: string): PictureError =>
  new PictureError(`it is saved as ${path}, and somebody changed it since; it is left as it is.`);

/** The work on one item. */
class Work {
  changes = 0;
  readonly tally: Tally = { sent: 0 };
  private left: Left | null;

  constructor(
    private readonly catalog: Catalog,
    private readonly root: string,
    private readonly record: ImportRecord,
    private readonly decision: Decision,
  ) {
    this.left = decision.work!.left;
  }

  async run(): Promise<void> {
    const { names, again } = this.decision.work!;
    for (const name of names) {
      const isAgain = name === again?.leaves.path;
      const request = { id: isAgain ? again!.request : newRequestId(), mayBeSaved: isAgain };
      await (this.left === null ? this.create(name, request) : this.move(this.left, name, request));
    }
  }

  /**
   * Sends one change that leaves the item as `leaves`. An answer with anything else is about an item that is not ours,
   * or not ours alone any more. After a lost answer the site is asked for the request and the item.
   */
  private async change(
    { id: request }: MadeRequest,
    leaves: Left,
    send: () => Promise<{ item: MediaItem }>,
  ): Promise<void> {
    const { name } = this.decision.item;
    this.record.sending(name, request, leaves);
    try {
      const { item } = await send();
      if (item.id !== leaves.id) throw meanwhile(leaves.path);
      this.changes += 1;
      if (item.rev !== leaves.rev || item.path !== leaves.path) throw touched(item.path);
    } catch (error) {
      if (isTaken(error)) this.record.refused(name);
      if (!(error instanceof Unanswered)) throw error;
      await this.confirm(error, leaves);
    }
    this.record.saved(name, leaves);
    this.left = leaves;
  }

  private async confirm(lost: Unanswered, leaves: Left): Promise<void> {
    const { request, outcome } = lost;
    if (outcome === 'saved') this.changes += 1;
    const said = await this.record.confirms({ request, leaves }).catch(() => 'unknown'); // the first failure tells more
    if (said === 'unknown') throw lost;
    if (outcome !== 'saved') this.changes += 1;
    if (said === 'touched') throw touched(leaves.path);
  }

  private async create(path: string, request: MadeRequest): Promise<void> {
    const { core, site, files } = this.catalog;
    const { file, sha256, bytes, ext, title, alt, tags } = this.decision.item;
    const body = await bytesIn(this.root, file!, bytes);
    const isListed = body !== null && createHash('sha256').update(body).digest('hex') === sha256;
    if (!isListed) throw new PictureError(`${file} changed since it was checked.`);
    const picture = { file: file!, format: ext };
    const words = { ...(alt === null ? {} : { alt }), ...(tags.length === 0 ? {} : { tags }) };
    const id = { sha256, bytes, ext };
    const create = () =>
      core.media.create({ site, request: request.id, path, file: id, title, ...words, allowDuplicate: true });
    const rev = Object.keys(words).length === 0 ? 1 : 2; // the words are a second change of the same request
    const send = () => applied({ core, site, files }, picture, { body, id }, create, this.tally, request);
    await this.change(request, { id: itemIdOf(site, request.id), rev, path }, send);
  }

  private async move({ id, rev }: Left, to: string, request: MadeRequest): Promise<void> {
    const { core, site } = this.catalog;
    const move = () => core.media.move({ site, request: request.id, item: `~${id}`, rev, to });
    await this.change(request, { id, rev: rev + 1, path: to }, () => changeOnce(this.catalog, move, request));
  }
}

export const bytesToSend = (decisions: readonly Decision[]): number =>
  decisions.filter(({ work }) => work !== null && work.left === null).reduce((sum, { item }) => sum + item.bytes, 0);

/** Told of each item when its work is over, with the failure that ended it. */
export type OnImported = (done: ImportedItem, item: ListedItem, error?: unknown) => Promise<void> | void;

/** Does the work of the plan. A failure that is not about one item ends it, once the items under way are done. */
export async function importPictures(
  catalog: Catalog,
  root: string,
  decisions: readonly Decision[],
  record: ImportRecord,
  onImported: OnImported,
): Promise<void> {
  const withWork = decisions.filter(({ work }) => work !== null);
  const progressOf = toldAsOne(catalog.files, 'sending', bytesToSend(decisions));
  const onTransfer: Catalog['files']['onTransfer'] = (event) => {
    if (event.state === 'sending') progressOf(event.file)(event.done);
  };
  const told = { ...catalog, files: { ...catalog.files, onTransfer } };
  await eachOf(withWork, ITEMS_AT_ONCE, async (decision) => {
    const { item } = decision;
    const work = new Work(told, root, record, decision);
    const done = (outcome: ImportedItem['outcome']): ImportedItem => {
      const { changes, tally } = work;
      return { name: item.name, outcome, changes, sent: tally.sent };
    };
    try {
      await work.run();
      await onImported(done('done'), item);
    } catch (error) {
      await onImported(done('failed'), item, error);
      if (endsCommand(error)) throw error;
    }
  });
}
