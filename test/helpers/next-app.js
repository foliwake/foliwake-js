// Runs Next (`next build`, `next start`) for tests: in the example app, or in a copy of it with other files.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const EXAMPLE = fileURLToPath(new URL('../../examples/next-minimal', import.meta.url));
const NEXT_BIN = path.join(EXAMPLE, 'node_modules/next/dist/bin/next');
const TESTS = fileURLToPath(new URL('..', import.meta.url));
const COPIED = ['package.json', 'tsconfig.json', 'next.config.ts', 'app/layout.tsx', 'app/page.tsx'];

/** A copy of the example's frame with `files` (path to text) in it, removed after the test. */
export async function nextApp(t, name, files) {
  const dir = path.join(TESTS, `.next-app-${name}-${process.pid}`);
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const file of COPIED) await cp(path.join(EXAMPLE, file), path.join(dir, file));
  await symlink(path.join(EXAMPLE, 'node_modules'), path.join(dir, 'node_modules'), 'dir');
  for (const [file, text] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(dir, file)), { recursive: true });
    await writeFile(path.join(dir, file), text);
  }
  return dir;
}

export async function freePort() {
  const server = net.createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  server.close();
  return port;
}

/** Runs `next <args>` in `cwd`. */
export function next(args, env, cwd = EXAMPLE) {
  const child = spawn(process.execPath, [NEXT_BIN, ...args], { cwd, env: { ...process.env, ...env } });
  let output = '';
  child.stdout.on('data', (chunk) => (output += chunk));
  child.stderr.on('data', (chunk) => (output += chunk));
  return { child, output: () => output };
}

/** `next build` to its end: the exit code and everything it printed. */
export async function nextBuild(env, cwd = EXAMPLE) {
  const run = next(['build'], env, cwd);
  const [code] = await once(run.child, 'close');
  return { code, output: run.output() };
}

export async function waitForServer(url, run) {
  for (let i = 0; i < 100; i += 1) {
    try {
      return await fetch(url);
    } catch {
      if (run.child.exitCode !== null) throw new Error(`next start exited:\n${run.output()}`);
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }
  throw new Error(`next start did not answer:\n${run.output()}`);
}

/** `next start` on a port of its own, stopped after the test. */
export async function nextStart(t, env, cwd = EXAMPLE) {
  const port = await freePort();
  const run = next(['start', '--port', String(port), '--hostname', '127.0.0.1'], env, cwd);
  t.after(() => run.child.kill('SIGTERM')); // only this test's own process
  const origin = `http://127.0.0.1:${port}`;
  await waitForServer(origin, run);
  return { origin, output: run.output };
}
