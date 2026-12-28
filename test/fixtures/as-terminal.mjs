// Loaded before a command (`node --import`) whose pipes are to pass for a terminal, so that it asks a person.
for (const stream of [process.stdin, process.stdout]) stream.isTTY = true;
process.stdout.getWindowSize = () => [120, 40];
process.stdin.setRawMode = () => process.stdin;
