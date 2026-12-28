// The text of the `foliwake asset` commands about items of the media catalog.
import type { CoreOutput } from '@foliwake/core-contract';

import type { AddedItem, MediaItem } from '../media/add-item.js';
import { referenceOf } from '../media/add-item.js';
import { aNounOf, shownExt } from '../media/item-kinds.js';
import { COMMAND } from '../settings.js';

type Row = CoreOutput<'media.list'>['items'][number];

const KB = 1024;

function sizeOf(bytes: number): string {
  if (bytes < KB) return `${bytes} B`;
  if (bytes < KB * KB) return `${(bytes / KB).toFixed(1)} KB`;
  if (bytes < KB ** 3) return `${(bytes / KB / KB).toFixed(1)} MB`;
  return `${(bytes / KB ** 3).toFixed(1)} GB`;
}

/** The Markdown that names an item in a page; for an item that pages cannot link yet, that, and how to get its file. */
export function linkLine({ reference, path, kind }: Pick<AddedItem, 'reference' | 'path' | 'kind'>): string {
  if (reference !== null) return reference;
  const download = `\`${COMMAND} asset fetch --item ${path}\` downloads it`;
  return `No reference: pages cannot link ${aNounOf(kind)} of the media catalog yet. ${download}.`;
}

const altLines = (alt: Row['alt']): string[] => {
  if (alt === null) return ['(none)'];
  if (typeof alt === 'string') return [alt === '' ? '(empty: decorative)' : alt];
  return Object.entries(alt).map(([language, text]) => `${language}: ${text}`);
};

/** What the list says of an item last: a picture's alt text, which other files have only by chance. */
function lastCell({ alt, kind, trashed }: Row): string {
  if (trashed) return `in the trash since ${trashed.at}`;
  return kind === 'image' || alt !== null ? altLines(alt).join(' | ') : '';
}

export function itemRowLines(rows: readonly Row[]): string[] {
  const cells = rows.map((row) => [
    row.path,
    row.kind,
    `${shownExt(row.current)} ${sizeOf(row.current.bytes)}`,
    `v${row.current.n}`,
    lastCell(row),
  ]);
  const width = (column: number) => Math.max(...cells.map((row) => row[column]!.length));
  const widths = [0, 1, 2, 3].map(width);
  return cells.map((row) =>
    row
      .map((cell, column) => cell.padEnd(widths[column] ?? 0))
      .join('  ')
      .trimEnd(),
  );
}

const versionLine = (item: MediaItem, version: MediaItem['versions'][number]): string => {
  const { n, bytes, width, height, at, by, sha256 } = version;
  const dimensions = width === null || height === null ? '' : `, ${width}×${height}`;
  const mark = n === item.current ? ' (current)' : '';
  return `  v${n}${mark}: ${shownExt(version)}, ${sizeOf(bytes)}${dimensions}; ${at} by ${by}; ${sha256.slice(0, 12)}…`;
};

export function itemLines(item: MediaItem): string[] {
  const former = item.aliases.length > 0 ? [`Former names: ${item.aliases.join(', ')}`] : [];
  const reference = referenceOf(item);
  const hasAlt = item.kind === 'image' || item.alt !== null;
  return [
    `${item.path} (${item.kind}, ${item.id})`,
    ...(item.trashed ? [`In the trash since ${item.trashed.at}, put there by ${item.trashed.by}`] : []),
    `Title: ${item.title}`,
    ...(hasAlt ? altLines(item.alt).map((line) => `Alt: ${line}`) : []),
    `Tags: ${item.tags.length > 0 ? item.tags.join(', ') : '(none)'}`,
    ...former,
    'Versions:',
    ...item.versions.map((version) => versionLine(item, version)),
    reference === null ? linkLine({ ...item, reference }) : `Reference: ${reference}`,
  ];
}

export function addedLine({ file, path, version, outcome, sent }: AddedItem): string {
  const bytes = sent === 0 ? 'nothing sent' : `${sizeOf(sent)} sent`;
  const lines = {
    created: `added as ${path}`,
    changed: `${path} is updated, now at version ${version}`,
    unchanged: `already there as ${path}, version ${version}`,
  };
  return `${file}: ${lines[outcome]} (${bytes})`;
}
