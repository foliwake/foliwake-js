// A stand-in for the showroom of demos on GitHub: archives made by `git archive`, as GitHub makes them, or written by
// hand with what Git would never write; and a local HTTP server that answers with one. No test leaves this computer.
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { gzipSync } from 'node:zlib';

const BLOCK = 512;
const GIT_BUFFER = 64 * 1024 * 1024;

/** `git archive` of a checkout's last commit, below one folder, as GitHub serves a repository. */
export function archiveOf(checkout, env = process.env) {
  const args = ['archive', '--format=tar.gz', '--prefix=foliwake-showroom-0ec9277/', 'HEAD'];
  return execFileSync('git', args, { cwd: checkout, env, maxBuffer: GIT_BUFFER, timeout: 30_000 });
}

function tarHeader({ path, type = '0', size, linkTo = '' }) {
  const header = Buffer.alloc(BLOCK);
  header.write(path, 0, 100);
  header.write('0000644\0', 100);
  header.write(`${size.toString(8).padStart(11, '0')}\0`, 124);
  header.write('        ', 148);
  header.write(type, 156);
  header.write(linkTo, 157, 100);
  header.write('ustar\x0000', 257);
  const sum = header.reduce((total, byte) => total + byte, 0);
  header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148);
  return header;
}

/** An unpacked tar of entries `{ path, body, type, linkTo }`, written as given: nothing is checked. */
export function tarOf(entries) {
  const blocks = entries.flatMap((entry) => {
    const body = Buffer.from(entry.body ?? '');
    const padding = Buffer.alloc((BLOCK - (body.length % BLOCK)) % BLOCK);
    return [tarHeader({ ...entry, size: body.length }), body, padding];
  });
  return Buffer.concat([...blocks, Buffer.alloc(2 * BLOCK)]);
}

/** A tar.gz with the demo `evil`: the given files (project paths and bytes), then the extra entries as they are. */
export function demoArchive(files, extra = []) {
  const entries = files.map(({ path, bytes }) => ({ path: `showroom/demos/evil/${path}`, body: bytes }));
  return gzipSync(tarOf([...entries, ...extra]));
}

/** A local server that gives every request to `answer(request, response)`; a buffer is simply sent. */
export async function serve(answer) {
  const requests = [];
  const server = createServer((request, response) => {
    requests.push(request.url);
    if (Buffer.isBuffer(answer)) response.end(answer);
    else answer(request, response);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const close = () =>
    new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections();
    });
  return { address: `http://127.0.0.1:${server.address().port}/HEAD.tar.gz`, requests, close };
}
