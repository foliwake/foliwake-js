// The image whose engine restores an archive. What an archive says is not checked before an engine has read it, so an
// image that it names is run by itself only when it is one of the project's own, by its digest, or the one that this
// instance runs anyway. Any other has to be named by a person.
import type { ArchiveHead } from './archive-head.js';
import { ownImage } from './backup.js';
import { DEFAULT_IMAGE } from './compose-file.js';
import { type DockerContext, DockerFailure, DockerUsageError } from './context.js';
import { type HelperImage, knowsInstanceArchives } from './helper.js';
import { downloadMissing, imageFacts, ownPlatform } from './images.js';
import { type Instance, containerOf } from './instance.js';
import { printable } from './runner.js';
import { shellWord } from './shell-word.js';

const DIGEST = /^[\w][\w.:/-]*@sha256:[0-9a-f]{64}$/;
const OWN_REPOSITORY = DEFAULT_IMAGE.replace(/:[^:/]+$/, '');

const NEWER = `name an image with --image, the one that made the backup or a newer one, such as ${DEFAULT_IMAGE}`;

/** The first digest that the archive names: the engine's guide joins several of one image with spaces. */
const digestOf = ({ image }: ArchiveHead): string | null => image.digest?.split(' ')[0] ?? null;

/** The exact image that the server of the archive ran, as a registry has it; null: a local build, or none is named. */
export function exactImage(head: ArchiveHead): string | null {
  const digest = [digestOf(head), head.image.ref].find((name) => name !== null && DIGEST.test(name));
  return digest ?? null;
}

/** Whether this exact image is one of the project's own. */
export const isOwnImage = (exact: string): boolean => exact.startsWith(`${OWN_REPOSITORY}@`);

/** Whether `image` is a tag of the project's own repository. */
export const isOwnTag = (image: string): boolean => /^:[\w][\w.-]*$/.test(image.replace(OWN_REPOSITORY, ''));

/** The image that a restored instance runs, and why it is that one. */
export interface ImageToRun {
  exact: string;
  /** False: the one of the backup needs a person's word, so it is the one that was named with --image. */
  isOfBackup: boolean;
}

/**
 * What an archive names is as little to be run after the restore as for it: the project's own image, or the one that
 * was named. Any other backup starts on the image that restored it.
 */
export async function imageToRun(
  ctx: DockerContext,
  head: ArchiveHead,
  restoredWith: HelperImage,
): Promise<ImageToRun> {
  const recorded = exactImage(head);
  if (recorded !== null && (isOwnImage(recorded) || recorded === restoredWith.image)) {
    return { exact: recorded, isOfBackup: true };
  }
  const digest = (await imageFacts(ctx, restoredWith.image, restoredWith.platform))?.digest;
  return { exact: digest ?? restoredWith.image, isOfBackup: digest !== undefined && digest === recorded };
}

/** Whether the server of this instance runs the image that the archive names. */
async function isImageOf(ctx: DockerContext, instance: Instance, head: ArchiveHead): Promise<boolean> {
  const server = containerOf(instance, 'server');
  const recorded = digestOf(head);
  if (!server || recorded === null) return false;
  if (recorded === server.imageId) return true;
  return (await imageFacts(ctx, server.imageId, server.platform))?.digest === recorded;
}

function notRun({ image }: ArchiveHead, exact: string | null): DockerUsageError {
  const ref = exact ?? image.ref;
  if (ref === null) return new DockerUsageError(`The backup does not say which image it is of: ${NEWER}.`);
  const what = exact ? 'which is not one of the Foliwake project' : 'a local build';
  const trust = exact ? ` If you trust it: --image ${shellWord(printable(exact))}.` : '';
  return new DockerUsageError(
    `The backup is of the image ${printable(ref)}, ${what}. An image that only an archive names is not run by ` +
      `itself. Nothing was changed.${trust} Or ${NEWER}.`,
  );
}

async function recordedImage(ctx: DockerContext, instance: Instance, head: ArchiveHead): Promise<HelperImage> {
  if (await isImageOf(ctx, instance, head)) return ownImage(ctx, instance);
  const exact = exactImage(head);
  if (exact === null || !isOwnImage(exact)) throw notRun(head, exact);
  return { image: exact, platform: containerOf(instance, 'server')?.platform || ownPlatform(ctx) };
}

async function download(ctx: DockerContext, { image, platform }: HelperImage): Promise<void> {
  try {
    await downloadMissing(ctx, [image], platform || undefined);
  } catch (error) {
    if (!(error instanceof DockerFailure)) throw error;
    throw new DockerFailure(`${error.message}\nIf that image is gone, ${NEWER}.`);
  }
}

export interface RestoreImageRequest {
  /** The archive when it is of a whole instance; null: of the data alone, or it cannot be read. */
  whole: ArchiveHead | null;
  /** --image. */
  named: string | undefined;
  /** Whether present data is replaced. */
  replaces: boolean;
}

/**
 * Refuses an engine that must not do this restore. One from before the archives of a whole instance does not know them,
 * and deletes the present data before it has looked at an archive.
 */
async function checkAble(ctx: DockerContext, helper: HelperImage, { whole, replaces }: RestoreImageRequest) {
  if (!whole && !replaces) return;
  if (await knowsInstanceArchives(ctx, helper)) return;
  const made = whole?.engine ? ` Engine ${printable(whole.engine)} made this one.` : '';
  const why = whole
    ? `does not know archives of a whole instance.${made}`
    : 'deletes the present data before it has checked the backup.';
  throw new DockerUsageError(`The engine of ${helper.image} is older and ${why} Nothing was changed; ${NEWER}.`);
}

/** The image to restore with, on this engine; which one is said. */
export async function chooseRestoreImage(
  ctx: DockerContext,
  instance: Instance,
  request: RestoreImageRequest,
): Promise<HelperImage> {
  const { whole, named } = request;
  let helper: HelperImage;
  if (named) helper = { image: named, platform: containerOf(instance, 'server')?.platform || ownPlatform(ctx) };
  else helper = whole ? await recordedImage(ctx, instance, whole) : await ownImage(ctx, instance);
  await download(ctx, helper);
  await checkAble(ctx, helper, request);
  const why = named ? 'named with --image' : whole ? 'the one the backup is of' : `the one of ${instance.name}`;
  ctx.err(`Restoring with the image ${helper.image} (${why}).`);
  return helper;
}
