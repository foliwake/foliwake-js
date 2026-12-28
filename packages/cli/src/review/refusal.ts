// What the review does not do as asked, with the words for the person at the page.
export type RefusalCode =
  /** The page had another state than there is now. */
  | 'stale'
  /** The card is another one than the page showed. */
  | 'changed'
  /** One of the sides was not shown. */
  | 'not-seen'
  /** Several pages use it, and nobody said that all of them are meant. */
  | 'several-pages'
  | 'cannot-choose'
  | 'words'
  | 'nothing-chosen'
  | 'refused'
  | 'unknown-pages'
  /** The server or the disk did not do its part. */
  | 'failed'
  | 'ended'
  | 'invalid';

export class ReviewRefusal extends Error {
  constructor(
    readonly code: RefusalCode,
    message: string,
  ) {
    super(message);
  }
}
