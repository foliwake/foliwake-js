// The background process of one update check (`node check-worker.js npm <slot>` or `server <slot> <origin>`),
// started detached by notices.ts so that the command it came from never waits for the network. It writes the file
// of its attempt and ends.
import { getText } from './http-get.js';
import { checkOfArgs, runCheck } from './check-run.js';

const attempt = checkOfArgs(process.argv.slice(2));
if (attempt) await runCheck(attempt, { get: getText, now: Date.now, env: process.env }).catch(() => {});
