// The data files a page links, as a block finds them.

/** A link to a data file. */
export interface DataLink {
  /** The file's own name (`stores.fwix`), the same in development and live; null on a page that does not say it. */
  name: string | null;
  /** The link's title, or ''. */
  title: string;
  /** The file's kind (`indexed`, `text`, …). */
  kind: string;
  /** The file's media type, or ''. */
  type: string;
  /** Where to load the file from, absolute. Its last part is a hash on a published page, not the name. */
  url: string;
}

function dataLink(link: HTMLAnchorElement): DataLink {
  return {
    name: link.getAttribute('data-file-name'),
    title: link.title,
    kind: link.getAttribute('data-file') ?? '',
    type: link.type,
    url: link.href,
  };
}

/**
 * The data files linked inside a block, in document order.
 *
 * @param block - The block's root element.
 */
export function dataLinks(block: ParentNode): DataLink[] {
  return Array.from(block.querySelectorAll<HTMLAnchorElement>('a[data-file][href]'), dataLink);
}
