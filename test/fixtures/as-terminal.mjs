// Loaded before a command (`node --import`) whose stdin and stderr are to pass for a terminal: it asks a person then.
// Its stdout stays a pipe, as in `foliwake … | tee log`.
for (const stream of [process.stdin, process.stderr]) stream.isTTY = true;
process.stderr.getWindowSize = () => [120, 40];
process.stdin.setRawMode = () => process.stdin;
