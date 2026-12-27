// The text of the `foliwake asset` commands about items of the media catalog.
import type { CoreOutput } from '@foliwake/core-contract';

import type { AddedPicture, MediaItem } from '../media/add-picture.js';
import { referenceOf } from '../media/add-picture.js';

type Row = CoreOutput<'media.list'>['items'][number];

const KB = 1024;

function sizeOf(bytes: number): string {
  if (bytes < KB) return `${bytes} B`;
  if (bytes < KB * KB) return `${(bytes / KB).toFixed(1)} KB`;
  return `${(bytes / KB / KB).toFixed(1)} MB`;
}

const altLines = (alt: Row['alt']): string[] => {
  if (alt === null) return ['(none)'];
  if (typeof alt === 'string') return [alt === '' ? '(empty: decorative)' : alt];
  return Object.entries(alt).map(([language, text]) => `${language}: ${text}`);
};

export function itemRowLines(rows: readonly Row[]): string[] {
  const cells = rows.map(({ path, kind, current, alt, trashed }) => [
    path,
    kind,
    `${current.ext} ${sizeOf(current.bytes)}`,
    `v${current.n}`,
    trashed ? `in the trash since ${trashed.at}` : altLines(alt).join(' | '),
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
  const { n, ext, bytes, width, height, at, by, sha256 } = version;
  const dimensions = width === null || height === null ? '' : `, ${width}×${height}`;
  const mark = n === item.current ? ' (current)' : '';
  return `  v${n}${mark}: ${ext}, ${sizeOf(bytes)}${dimensions}; ${at} by ${by}; ${sha256.slice(0, 12)}…`;
};

export function itemLines(item: MediaItem): string[] {
  const former = item.aliases.length > 0 ? [`Former names: ${item.aliases.join(', ')}`] : [];
  return [
    `${item.path} (${item.kind}, ${item.id})`,
    ...(item.trashed ? [`In the trash since ${item.trashed.at}, put there by ${item.trashed.by}`] : []),
    `Title: ${item.title}`,
    ...altLines(item.alt).map((line) => `Alt: ${line}`),
    `Tags: ${item.tags.length > 0 ? item.tags.join(', ') : '(none)'}`,
    ...former,
    'Versions:',
    ...item.versions.map((version) => versionLine(item, version)),
    `Reference: ${referenceOf(item)}`,
  ];
}

export function addedLine({ file, path, version, outcome, sent }: AddedPicture): string {
  const bytes = sent === 0 ? 'nothing sent' : `${sizeOf(sent)} sent`;
  const lines = {
    created: `added as ${path}`,
    changed: `${path} is updated, now at version ${version}`,
    unchanged: `already there as ${path}, version ${version}`,
  };
  return `${file}: ${lines[outcome]} (${bytes})`;
}
