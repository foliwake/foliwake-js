// Rows as payloads. The format's own functions want the meta of a finished file; a script has the meta it gives to the
// writer, which lacks the two fields that the writer sets. Neither is read here.
import type { Meta } from './format/meta.js';
import { encodeGroup as groupPayload, encodeRow as rowPayload, type Row } from './format/rows.js';
import type { MetaInput } from './format/writer.js';

/** The payload of one row (`row-json/1`): exactly the columns of the meta, each of its type or null. */
export const encodeRow = (meta: MetaInput, row: Row): Uint8Array => rowPayload(meta as Meta, row);

/** The payload of the rows that share a key (`row-json-group/1`); no two may share the primary key. */
export const encodeGroup = (meta: MetaInput, rows: Row[]): Uint8Array => groupPayload(meta as Meta, rows);
