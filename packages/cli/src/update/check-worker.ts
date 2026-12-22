// The background process of one update check (`node check-worker.js npm|server <origin>`), started detached by
// notices.ts so that the command it came from never waits for the network. It writes update-check.json and ends.
import { getText } from './http-get.js';
import { checkOfArgs, runCheck } from './check-run.js';

const check = checkOfArgs(process.argv.slice(2));
if (check) await runCheck(check, { get: getText, now: Date.now, env: process.env }).catch(() => {});
