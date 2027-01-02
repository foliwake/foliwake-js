// How this command serves an SVG on this computer, as every Foliwake server does.
export const SVG_TYPE = 'image/svg+xml';

/** With these a browser runs and loads nothing of an SVG, also when somebody opens it by its own address. */
export const SVG_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox",
});

/** The headers that a picture of this media type has besides those of every answer. */
export const pictureHeaders = (type: string): Readonly<Record<string, string>> =>
  type === SVG_TYPE ? SVG_HEADERS : {};
