// Whether the `asset:` names in the working files here lead to something, as the engine on this computer tells it
// (local-runtime.ts `assetReferences`). Its rows are of single places; here each wrong name is one entry with all its
// places. What was not checked stays part of the answer: nothing is right because nobody looked.
import type {
  AssetReferences,
  FormerName,
  NamePlace,
  NamedPicturesOptions,
  ReferenceProblem,
} from '../local-runtime.js';
import { withTarget } from './restore-command.js';
import { type AskedSite, type Unlooked, askEngine } from './working-uses.js';

export type Place = Pick<NamePlace, 'file' | 'line'>;

/** One wrong name, with every place that has it. The words are the engine's. */
export interface WrongName extends Pick<ReferenceProblem, 'code' | 'severity' | 'name' | 'message' | 'fix'> {
  places: (Place & Pick<ReferenceProblem, 'column' | 'component' | 'field'>)[];
}

/** A former name of an item, and the present one. */
export interface FormerNames extends Pick<FormerName, 'name' | 'path'> {
  places: Place[];
}

type Checked = Pick<AssetReferences, 'pages' | 'references' | 'catalog' | 'unread' | 'elsewhere'> & {
  state: 'read';
  /** The errors first, then the warnings. */
  problems: WrongName[];
  former: FormerNames[];
};

export type ReferencesReport = {
  site: string;
  server: string;
  /** False: something was not checked, so there may be more problems. */
  complete: boolean;
} & (Checked | Unlooked);

/** What the engine says once of a build that nobody answered: no fault of the name it is said at. */
const NOT_LOOKED_UP = 'CONTENT_ASSET_UNCHECKED';

/** The rows with the same key together, in the order of the first of each. */
function grouped<T>(rows: readonly T[], keyOf: (row: T) => string): T[][] {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const key = keyOf(row);
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [row]);
    else group.push(row);
  }
  return [...groups.values()];
}

function wrongName(rows: readonly ReferenceProblem[], asked: AskedSite): WrongName {
  const { code, severity, name, message, fix } = rows[0]!;
  const places = rows.map(({ file, line, column, component, field }) => ({ file, line, column, component, field }));
  return { code, severity, name, message, fix: fix && withTarget(fix, asked), places };
}

function wrongNames({ problems, catalog }: AssetReferences, asked: AskedSite): WrongName[] {
  const isAnswered = catalog.state === 'answered';
  const own = problems.filter(({ code }) => isAnswered || code !== NOT_LOOKED_UP);
  const names = grouped(own, ({ code, name }) => JSON.stringify([code, name])).map((rows) => wrongName(rows, asked));
  const ofSeverity = (severity: WrongName['severity']) => names.filter((each) => each.severity === severity);
  return [...ofSeverity('error'), ...ofSeverity('warning')];
}

function formerNames({ former }: AssetReferences): FormerNames[] {
  return grouped(former, ({ name }) => name).map((rows) => {
    const { name, path } = rows[0]!;
    return { name, path, places: rows.map(({ file, line }) => ({ file, line })) };
  });
}

/** Checks the names in the working files here against the media catalog of the site that is asked about. */
export async function checkReferences(
  asked: AskedSite,
  { config, content }: Pick<NamedPicturesOptions, 'config' | 'content'>,
): Promise<ReferencesReport> {
  const { site, origin: server } = asked;
  const answer = await askEngine((runtime) => runtime.assetReferences?.({ config, content, site, server }));
  if (answer.state === 'unread') return { site, server, complete: false, ...answer };
  const { found } = answer;
  const { pages, references, catalog, unread, elsewhere } = found;
  return {
    ...{ site, server },
    complete: found.complete && pages > 0, // without a page nothing was checked
    ...{ state: 'read', pages, references, catalog },
    problems: wrongNames(found, asked),
    former: formerNames(found),
    ...{ unread, elsewhere },
  };
}

export const errorsIn = (names: readonly WrongName[]): WrongName[] =>
  names.filter(({ severity }) => severity === 'error');

/** Whether everything was checked and nothing is wrong; a warning is no error. */
export const isAllRight = (report: ReferencesReport): boolean =>
  report.complete && report.state === 'read' && errorsIn(report.problems).length === 0;
