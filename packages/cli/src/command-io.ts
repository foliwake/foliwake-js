// Where a project command prints: what it did on stdout, problems and warnings on stderr. With `--json` stdout holds
// the JSON answer only, and stderr still gets the problems (oclif's own logToStderr is silent there).
import type { ConnectIO } from './connect.js';
import { TransferDisplay } from './files/transfer-display.js';

export function commandIO(log: (text: string) => void, json: boolean): ConnectIO {
  return {
    transfers: new TransferDisplay({ output: process.stderr, plain: json }),
    out: (text = '') => {
      if (!json) log(text);
    },
    err: (text = '') => {
      process.stderr.write(`${text}\n`);
    },
  };
}
