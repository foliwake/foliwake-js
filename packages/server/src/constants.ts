// Engine constants this package needs. @foliwake/release-formats is not published, so they are copied;
// test/packages/server-constants.test.js asserts they equal the engine's.

/** A code release id (release-formats `CODE_ID_PATTERN`). */
export const CODE_ID_PATTERN = /^cd_[0-9a-f]{32,64}$/;

/** Every file type site code may have, with the content type the proxy requires (release-formats code-files). */
export const CODE_FILE_TYPES: Readonly<Record<string, string>> = Object.freeze({
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.gif': 'image/gif',
});

/** The sandbox an SVG code file is served with (release-formats `codeFileHeaders('.svg')`). */
export const SVG_CODE_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox";

/**
 * First segments of a path inside a code release the proxy serves. `editor/` holds data authoring tools read (a
 * palette, block metadata); pages never load it, but it is served like the other site code.
 */
export const CODE_ROOTS: readonly string[] = Object.freeze(['components', 'scripts', 'styles', 'editor', '_foliwake']);

/**
 * A media key as the engine writes it: `<sha256>.<ext>`, images only. SVG (refused in 0.1) since 2026-11-16: the
 * engine's inline reference images (content-components.md §3.7), served with SVG_CODE_CSP like a code SVG.
 */
export const MEDIA_KEY_PATTERN = /^[0-9a-f]{64}\.(png|jpe?g|webp|gif|avif|svg)$/;
export const MEDIA_TYPES: Readonly<Record<string, string>> = Object.freeze({
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif',
  svg: 'image/svg+xml',
});

/** One segment of a path inside a code release, after a single decode. */
export const CODE_SEGMENT = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/;

/** A Foliwake page path: `/` or segments of lower-case letters and digits joined by single `-` or `_` (engine PATH_PATTERN). */
export const PAGE_PATH_PATTERN = /^\/(?:[a-z0-9]+(?:[-_][a-z0-9]+)*(?:\/[a-z0-9]+(?:[-_][a-z0-9]+)*)*)?$/;

/** The longest page path of the engine (release-formats `PATH_MAX_LENGTH`). */
export const PAGE_PATH_MAX_LENGTH = 200;

/** The header in which a site says what it did with a grant (./full-page). */
export const GRANT_RESULT_HEADER = 'X-Foliwake-Grant-Result';

/** Limits (bytes, ms). */
export const LIMITS = Object.freeze({
  body: 2 * 1024 * 1024,
  code: 5 * 1024 * 1024,
  media: 25 * 1024 * 1024,
  timeoutMs: 10_000,
  depth: 200,
});
