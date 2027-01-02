// How a file of each kind is shown and compared: the one place that knows what a kind is. A card names its `kind`.
//
// A viewer has
//   open(url, label)  → { element, ready }: `ready` settles with what the file is, once it can be seen; it fails with
//                       the reason when it cannot
//   factsText(facts)  → what the file is, in words
//   differences(draft, current, card) → notes on what a person may not see at once
import { el } from './dom.js';

/** Why the file did not come, in the words of this computer's answer. */
async function reasonOf(url) {
  const answer = await fetch(url).catch(() => null);
  if (answer === null) return 'The review does not answer.';
  return answer.ok ? 'The file is damaged, or your browser does not know its format.' : (await answer.text()).trim();
}

async function decoded(image, url) {
  image.src = url;
  try {
    await image.decode();
  } catch {
    throw new Error(await reasonOf(url));
  }
  return { width: image.naturalWidth, height: image.naturalHeight };
}

/** Shapes within one part in a hundred look the same. */
const isSameShape = (a, b) => Math.abs((a.width * b.height) / (a.height * b.width) - 1) < 0.01;

const picture = {
  open(url, label) {
    const element = el('img', { alt: label, decoding: 'async', draggable: 'false' });
    return { element, ready: decoded(element, url) };
  },
  factsText: ({ width, height }) => `${width} × ${height}`,
  differences(draft, current, card) {
    if (!isSameShape(draft, current)) return ['Another shape than the current version: a page may crop it.'];
    // A drawing is sharp in any size: its pixels say nothing.
    if ([card.ext, card.current.ext].includes('svg') || draft.width === current.width) return [];
    return [`${draft.width < current.width ? 'Fewer' : 'More'} pixels than the current version.`];
  },
};

const VIEWERS = { picture };

export const viewerOf = ({ kind }) => VIEWERS[kind];

/** The sides of a card in the order they are shown, each with its address. */
export function sidesOf(card) {
  if (card.seal === null || card.isOutdated) return [];
  const { seal, name, current, bytes } = card;
  const draft = { side: 'draft', title: 'Draft', url: `/files/${seal}/draft`, bytes, label: `Draft of ${name}` };
  if (current === null) return [draft];
  const title = `On the site now, version ${current.version}`;
  const label = `Current version of ${name}`;
  return [{ side: 'current', title, url: `/files/${seal}/current`, bytes: current.bytes, label }, draft];
}
