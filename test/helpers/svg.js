// SVG files for the tests of `foliwake asset`: drawings that the engine takes as pictures, and files it refuses.
import { gzipSync } from 'node:zlib';

export const svg = (inside, attributes = 'viewBox="0 0 40 20"') =>
  `<svg xmlns="http://www.w3.org/2000/svg" ${attributes}>\n${inside}\n</svg>\n`;

/** A small drawing that is another one for each number. */
export const drawn = (number) =>
  Buffer.from(svg(`<title>Drawing ${number}</title>\n<circle cx="20" cy="10" r="${1 + (number % 9)}" fill="#c33"/>`));

/** What is refused: the file, the words that say why, and the line; null: no one place is in the way. */
export const HARMFUL = {
  'a script': [svg('<g/>\n<script>alert(1)</script>'), /it has a script/, 3],
  'a handler': [svg('<path d="M0 0h4"\n onload="alert(1)"/>'), /it has a script \(onload\)/, 3],
  'a link to another site': [svg('<a href="https://site.example/"><g/></a>'), /something outside the file/, 2],
  'a picture of another site': [svg('<image href="https://site.example/a.png"/>'), /something outside the file/, 2],
  'a style sheet of another site': [svg('<style>\n@import "a.css";</style>'), /loads a style sheet/, 3],
  'an animation': [svg('<g>\n<animate attributeName="x"/></g>'), /it has an animation/, 3],
  'a part of a web page': [svg('<foreignObject/>'), /a part that is no SVG/, 2],
  'entities of its own': [`<!DOCTYPE svg [<!ENTITY a "b">]>\n${svg('<g/>')}`, /defines entities of its own/, 1],
  'a web page': ['<!doctype html><html><body>Hi</body></html>', /not well-formed XML/, 1],
  'one that was cut off': [svg('<g/>').slice(0, 60), /not well-formed XML/, null],
  'no size': [svg('<g/>', ''), /gives no size/, 1],
  'a compressed one': [gzipSync(svg('<g/>')), /it is compressed \(svgz\)/, null],
};
