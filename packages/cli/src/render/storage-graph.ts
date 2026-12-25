// The lines `foliwake inspect page` prints: for each page what it uses in storage, with its state and size, then what
// changed, and how far the reading got. A file that was not checked is said to be not checked, never missing.
import type { StorageGraph } from '../core-types.js';

type Node = StorageGraph['nodes'][number];
type Role = NonNullable<Node['roles']>[number];

const ROLE_NAMES: Record<Role, string> = {
  body: 'body',
  markdown: 'Markdown',
  'data-file': 'data file',
  companion: 'prepared file',
  'reference-image': 'reference image',
  'image-copy': 'image copy',
  uses: 'uses record'
};

const PRESENCE: Record<Node['presence'], string> = {
  present: 'present',
  missing: 'MISSING',
  failed: 'check failed',
  unsupported: 'cannot check',
  unchecked: 'not checked',
  'not-applicable': ''
};

function sizeText(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined) return '-';
  if (bytes < 1000) return `${bytes} B`;
  if (bytes < 1_000_000) return `${(bytes / 1000).toFixed(1)} kB`;
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}

const plural = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`;

const nameOf = (node: Node): string => (node.roles?.[0] === undefined ? 'release record' : ROLE_NAMES[node.roles[0]]);

/** What the storage graph's lines need to know about each node. */
interface Uses {
  nodes: Map<string, Node>;
  /** Page ID → the stored objects it uses, in the document's order. */
  byPage: Map<string, Node[]>;
  /** Object → how many of the asked pages use it. */
  users: Map<string, number>;
}

function usesOf(graph: StorageGraph): Uses {
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  const byPage = new Map<string, Node[]>();
  const users = new Map<string, number>();
  for (const { from, to } of graph.edges) {
    const target = nodes.get(to);
    if (!from.startsWith('entry:') || target?.key === undefined) continue;
    const page = from.slice('entry:'.length);
    byPage.set(page, [...(byPage.get(page) ?? []), target]);
    users.set(to, (users.get(to) ?? 0) + 1);
  }
  return { nodes, byPage, users };
}

/** The source names of a data file; the server gives the first ones and how many there are. */
function namesOf({ names = [], nameCount = names.length }: Node): string {
  if (names.length === 0) return '';
  const more = nameCount - names.length;
  return `  ${names.join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
}

function objectLine(node: Node, users: number): string {
  const kind = nameOf(node).padEnd(16);
  const state = PRESENCE[node.presence].padEnd(12);
  const shared = users > 1 ? `  (${users} of these pages)` : '';
  return `  ${kind}${state}  ${sizeText(node.size).padStart(9)}  ${node.key}${namesOf(node)}${shared}`;
}

function problemsOf(node: Node | undefined): string {
  const codes = (node?.problems ?? []).map((problem) => problem.code);
  return codes.length === 0 ? '' : `  [${codes.join(', ')}]`;
}

function pageLines(page: Node, uses: Uses): string[] {
  const id = page.id.slice('page:'.length);
  if (page.inRelease === false) return ['', `${id}  ${page.path ?? ''}`.trimEnd(), '  not in this release'];
  const entry = uses.nodes.get(`entry:${id}`);
  const objects = (uses.byPage.get(id) ?? []).map((node) => objectLine(node, uses.users.get(node.id) ?? 1));
  const unreadable = problemsOf(page) === '' ? [] : ['  what the release says about this page cannot be read'];
  return ['', `${id}  ${page.path ?? ''}${problemsOf(entry)}`.trimEnd(), ...unreadable, ...objects];
}

function selectorLines(graph: StorageGraph): string[] {
  const texts = { unresolved: 'no page has this address', unknown: 'the record of this page could not be read' };
  const drawn = new Set(graph.nodes.map((node) => node.id));
  return graph.selectors.flatMap(({ given, pageId, status }) => {
    if (status !== 'unresolved' && status !== 'unknown') return [];
    if (drawn.has(`page:${pageId}`)) return []; // the page says it itself
    return ['', 'path' in given ? given.path : given.id, `  ${texts[status]}`];
  });
}

function releaseLine({ channel, release }: StorageGraph): string {
  if (release === null) return 'Release    not read';
  const what = channel === 'preview' ? 'the current preview' : release.current ? 'live now' : 'an earlier live release';
  const when = release.committedAt ?? release.createdAt;
  return `Release    ${release.siteRelease} · ${what}${when === null ? '' : ` · ${when}`}`;
}

function diffLines({ diff }: StorageGraph): string[] {
  if (diff === undefined) return [];
  const before = diff.base === null ? 'the release before' : diff.base;
  if (diff.state === 'unavailable') {
    return [
      '',
      diff.base === null
        ? 'Changes    none before this release to compare with'
        : `Changes    ${before} could not be read`
    ];
  }
  if (diff.state !== 'complete') return ['', 'Changes    not compared: not everything was read'];
  const { added, removed, changed } = diff.nodes;
  if (added.length + removed.length + changed.length === 0) return ['', `Changes    none since ${before}`];
  const short = (id: string) =>
    id
      .replace(/^object:/, '')
      .replace(/^entry:/, 'page record ')
      .replace(/^page:/, 'page ');
  return [
    '',
    `Changes since ${before}`,
    ...added.map((id) => `  + ${short(id)}`),
    ...removed.map((id) => `  - ${short(id)}`),
    ...changed.map(({ id, fields }) => `  ~ ${short(id)}: ${fields.join(', ')}`)
  ];
}

const stopText = (stop: string | null): string => (stop === null ? '' : ` (stopped by: ${stop})`);

type Coverage = StorageGraph['coverage'];

function presenceLine({ presence }: Coverage): string {
  const { completed, checkable, missing, failed, records } = presence;
  const unread = records.failed + records.unchecked;
  const parts = [
    `${completed} of ${plural(checkable, 'file')} checked`,
    `${missing} missing`,
    ...(failed > 0 ? [`${failed} could not be checked`] : []),
    ...(unread > 0 ? [`${unread} of ${plural(records.total, 'uses record')} not read`] : [])
  ];
  return `Checked    ${parts.join(', ')}${stopText(presence.stoppedBy)}`;
}

function retentionLine({ retention }: Coverage): string {
  const { history, stoppedBy } = retention;
  const part = (name: 'live' | 'preview' | 'operations') => `${name} ${retention[name]}${stopText(stoppedBy[name])}`;
  const releases = `${plural(history.releasesScanned, 'release')} looked at${stopText(history.stoppedBy)}`;
  return `Kept by    ${part('live')}, ${part('preview')}, ${part('operations')}, ${releases}`;
}

function coverageLines({ coverage, budget, cached }: StorageGraph): string[] {
  const { graph } = coverage;
  const unreadable = graph.state === 'incomplete' && graph.stoppedBy === null ? ': a record cannot be read' : '';
  return [
    '',
    ...(graph.state === 'complete' ? [] : [`Graph      ${graph.state}${unreadable}${stopText(graph.stoppedBy)}`]),
    presenceLine(coverage),
    retentionLine(coverage),
    `Read       ${plural(budget.used.records, 'record')} in ${(budget.used.timeMs / 1000).toFixed(1)} s` +
      (cached ? ' (an answer of the last 30 seconds; --refresh reads again)' : '')
  ];
}

const HISTORY_NOTES: Partial<Record<StorageGraph['coverage']['release'], string>> = {
  'beyond-capacity':
    'This release is deeper in the history than one request goes; on the server itself it goes further.',
  broken: 'The history is broken here: a release record is missing or cannot be read.'
};

/** The lines `foliwake inspect page` prints. */
export function storageGraphLines(graph: StorageGraph): string[] {
  const uses = usesOf(graph);
  const pages = graph.nodes.filter((node) => node.kind === 'page');
  const note = HISTORY_NOTES[graph.coverage.release];
  const broken = pages.length > 0 ? [] : graph.nodes.map((node) => `${node.key}${problemsOf(node)}`);
  return [
    releaseLine(graph),
    ...(note === undefined ? [] : [note]),
    ...broken,
    ...pages.flatMap((page) => pageLines(page, uses)),
    ...selectorLines(graph),
    ...diffLines(graph),
    ...coverageLines(graph)
  ];
}
