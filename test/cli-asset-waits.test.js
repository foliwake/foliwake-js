// How long and how often the files API client of @foliwake/cli asks: one elapsed-time limit for each waiting phase,
// with requests and pauses cut to it and the time of sending left out; and what it does when another client, a lost
// answer or an ended session comes between.
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import { ensureBlobs } from '../packages/cli/dist/files/ensure-blobs.js';
import { HeldFile } from '../packages/cli/dist/files/held-file.js';
import { uploadFile } from '../packages/cli/dist/files/upload.js';
import { versionFile } from '../packages/cli/dist/media/version-file.js';
import { PART_BYTES, SITE, TOKEN, sha256Of, startFilesApi } from './helpers/fake-files-api.js';

const LIMIT_MS = 600;
/** What a busy computer may add to a limit. */
const SLACK_MS = 2500;
const BYTES = Buffer.alloc(2 * PART_BYTES + 100, 7);
const SHA256 = sha256Of(BYTES);
const VERIFYING = { status: 'verifying', retryAfter: 0 };
const PRESENT = { status: 'present' };
const refused = (status, code, more = {}) => ({ status, body: { error: { code, message: `Said ${code}.`, ...more } } });

describe('the waits of the files API client', { timeout: 120_000 }, () => {
  let api;
  let root;
  let file;
  before(async () => {
    api = await startFilesApi();
    root = await mkdtemp(path.join(os.tmpdir(), 'foliwake-waits-'));
    file = { path: path.join(root, 'a.mp3'), sha256: SHA256, bytes: BYTES.length, ext: 'mp3' };
    await writeFile(file.path, BYTES);
    file.held = await HeldFile.at(file.path);
  });
  after(async () => {
    await api?.close();
    await rm(root, { recursive: true, force: true });
  });
  beforeEach(() => api.reset());

  const clientWith = (more = {}) => ({ origin: api.origin, site: SITE, token: TOKEN, ...more });
  const upload = (more) => uploadFile(clientWith(more), file);
  const requests = (pattern) => api.state.requests.filter((request) => pattern.test(request));
  /** The batch answers `answer` as long as it is asked. */
  const alwaysAnswer = (answer) => {
    const objects = [{ sha256: SHA256, ...answer }];
    api.state.intercept = (request) => (request.endsWith('/batch') ? { status: 200, body: { objects } } : undefined);
  };

  async function timed(promise) {
    const started = performance.now();
    const error = await promise.then(
      () => null,
      (reason) => reason,
    );
    return { error, ms: performance.now() - started };
  }

  describe('the limit of requests that the server counts together', () => {
    const LIMITED = refused(429, 'RATE_LIMITED'); // it names no pause: the first is of 2 seconds, the next of 4
    const fileOf = async (number) => {
      const bytes = Buffer.from(`file ${number}`);
      const place = path.join(root, `f${number}.mp3`);
      await writeFile(place, bytes);
      return { path: place, sha256: sha256Of(bytes), bytes: bytes.length, ext: 'mp3', held: await HeldFile.at(place) };
    };
    const askedFor = (request, body) =>
      request.endsWith('/batch') ? JSON.parse(body.toString('utf8')).objects[0].sha256 : request.split(/[/.]/).at(-2);

    test('one that waits holds up the others, also when it is limited again while they sleep', async () => {
      const began = performance.now();
      const now = () => performance.now() - began;
      const [slow, quick, third] = await Promise.all([1, 2, 3].map(fileOf));
      const passed = [];
      let isQuickLimited = false;
      let isSlowLimited = false;
      api.state.intercept = async (request, body) => {
        const sha256 = askedFor(request, body);
        if (sha256 === slow.sha256 && !isSlowLimited) {
          isSlowLimited = true;
          await sleep(1_000); // it was sent before the other was limited, and is limited after that
          return LIMITED;
        }
        if (sha256 === quick.sha256 && !isQuickLimited) {
          isQuickLimited = true;
          return LIMITED;
        }
        passed.push(now());
        return undefined;
      };
      const uploads = [slow, quick].map((each) => uploadFile(clientWith(), each));
      await sleep(300);
      await Promise.all([...uploads, uploadFile(clientWith(), third)]);
      assert.ok(passed.length >= 6);
      assert.ok(Math.min(...passed) >= 2_900, `the second pause ends after 3 s: ${passed.map(Math.round)}`);
    });

    test('a file is not starved by others that use up what it waits for', async () => {
      const [starved, ...others] = await Promise.all(Array.from({ length: 120 }, (_, at) => fileOf(10 + at)));
      let lastOther = 0;
      let refusals = 0;
      api.state.intercept = async (request, body) => {
        if (askedFor(request, body) !== starved.sha256) {
          await sleep(60);
          lastOther = performance.now();
          return undefined;
        }
        if (performance.now() - lastOther > 1_000) return undefined;
        refusals += 1;
        return LIMITED;
      };
      const inTurn = async (files) => {
        for (const each of files) await uploadFile(clientWith(), each);
      };
      const beside = [inTurn(others.slice(0, 60)), inTurn(others.slice(60))];
      await sleep(200);
      await uploadFile(clientWith(), starved);
      const isFirst = refusals === 1;
      await Promise.all(beside);
      assert.ok(isFirst, `it was limited ${refusals} times`);
    });

    test('a request is not sent once its time is over, and another budget does not wait', async () => {
      const [first, second] = await Promise.all([200, 201].map(fileOf));
      let isLimited = false;
      api.state.intercept = (request, body) => {
        if (askedFor(request, body) !== first.sha256 || isLimited) return undefined;
        isLimited = true;
        return LIMITED;
      };
      const waiting = uploadFile(clientWith(), first);
      await sleep(200);
      const before = api.state.requests.length;
      const { error, ms } = await timed(uploadFile(clientWith({ maxWaitMs: 300 }), second));
      assert.equal(error?.code, 'RATE_LIMITED');
      assert.ok(ms >= 250 && ms < 1_500, `${ms} ms`);
      assert.equal(api.state.requests.length, before, 'nothing was sent');
      const original = await timed(versionFile(clientWith(), { id: 'as_1', version: 1 }));
      assert.equal(original.error.code, 'MEDIA_VERSION_UNKNOWN');
      assert.ok(original.ms < 1_000, `${original.ms} ms`);
      await waiting;
    });
  });

  function assertWithinLimit({ ms }) {
    assert.ok(ms >= LIMIT_MS - 50, `gave up after ${ms} ms`);
    assert.ok(ms < LIMIT_MS + SLACK_MS, `waited ${ms} ms`);
  }

  describe('the limit of a waiting phase', () => {
    test('a server that is busy for ever and asks for no pause', async () => {
      api.state.intercept = () => refused(503, 'FILE_CHECK_BUSY', { retryAfter: 0 });
      const waited = await timed(upload({ maxWaitMs: LIMIT_MS }));
      assert.equal(waited.error?.code, 'FILE_CHECK_BUSY');
      assertWithinLimit(waited);
      assert.ok(api.state.requests.length <= 10, `${api.state.requests.length} requests`);
    });

    test('a pause longer than the limit is cut', async () => {
      const codes = { verifying: 'FILE_CHECK_WAIT_TIMEOUT', uploading: 'UPLOAD_WAIT_TIMEOUT' };
      for (const [status, code] of Object.entries(codes)) {
        alwaysAnswer({ status, retryAfter: 3600 });
        const waited = await timed(upload({ maxWaitMs: LIMIT_MS }));
        assert.equal(waited.error?.code, code);
        assertWithinLimit(waited);
      }
    });

    test('a question that gets no answer ends with the phase', async () => {
      alwaysAnswer(VERIFYING);
      const first = api.state.intercept;
      api.state.intercept = (request) => (api.state.requests.length > 1 ? 'hold' : first(request));
      const waited = await timed(upload({ maxWaitMs: LIMIT_MS }));
      assert.equal(waited.error?.code, 'FILE_CHECK_WAIT_TIMEOUT');
      assertWithinLimit(waited);
    });

    test('busy answers and questions about a check share one phase', async () => {
      let asked = 0;
      api.state.intercept = (request) => {
        if (!request.endsWith('/batch')) return undefined;
        asked += 1;
        if (asked % 2 === 0) return refused(503, 'FILE_CHECK_BUSY', { retryAfter: 0.1 });
        return { status: 200, body: { objects: [{ sha256: SHA256, status: 'verifying', retryAfter: 0.1 }] } };
      };
      const waited = await timed(upload({ maxWaitMs: LIMIT_MS }));
      assert.ok(waited.error);
      assertWithinLimit(waited);
    });

    describe('a whole file in one request', () => {
      const small = Buffer.alloc(PART_BYTES, 9);
      let whole;
      before(async () => {
        whole = { path: path.join(root, 'small.mp3'), sha256: sha256Of(small), bytes: small.length, ext: 'mp3' };
        await writeFile(whole.path, small);
        whole.held = await HeldFile.at(whole.path);
      });
      const busyOnce = (then) => {
        let puts = 0;
        api.state.intercept = (request) => {
          if (!request.startsWith('PUT')) return undefined;
          puts += 1;
          return puts === 1 ? refused(503, 'FILE_CHECK_BUSY', { retryAfter: 0 }) : then();
        };
      };

      test('sent again to a busy server that then says nothing: the phase ends it', async () => {
        busyOnce(() => 'hold');
        const waited = await timed(uploadFile(clientWith({ maxWaitMs: LIMIT_MS }), whole));
        assert.equal(waited.error?.code, 'FILE_CHECK_BUSY');
        assertWithinLimit(waited);
      });

      test('the time its bytes take is not part of the phase', async () => {
        busyOnce(() => sleep(50));
        let timesSent = 0;
        const onTransfer = ({ state, done }) => {
          if (state !== 'sending' || done !== small.length) return;
          timesSent += 1;
          const until = performance.now() + LIMIT_MS + 200; // the sending itself takes longer than the phase
          while (performance.now() < until);
        };
        const { error } = await timed(uploadFile(clientWith({ maxWaitMs: LIMIT_MS, onTransfer }), whole));
        assert.equal(error, null);
        assert.equal(timesSent, 2);
      });
    });

    test("the check of a large indexed file has the engine's limit, with a copy and without", async (context) => {
      const minutes = 60_000;
      const real = globalThis.setTimeout;
      /** The longest pause that was asked for, in minutes; it is not made. */
      const longest = async (run) => {
        const delays = [];
        api.state.batchAnswers.set(SHA256, [{ status: 'verifying', retryAfter: 360_000 }, PRESENT]);
        const mocked = context.mock.method(globalThis, 'setTimeout', (callback, ms, ...args) => {
          delays.push(ms);
          return real(callback, ms > 6 * minutes ? 0 : ms, ...args);
        });
        try {
          await run();
        } finally {
          mocked.mock.restore();
        }
        return Math.round(Math.max(...delays) / minutes);
      };
      // 3 minutes and 1 more for each 100 MiB, as the engine gives its check, and 5 for the files before this one.
      const cases = [
        { ext: 'fwix', mib: 100, limit: 9 },
        { ext: 'fwix', mib: 2000, limit: 28 },
        { ext: 'fwix', mib: 64, limit: 30 },
        { ext: 'mp3', mib: 100, limit: 30 },
      ];
      for (const { ext, mib, limit } of cases) {
        const bytes = mib * 1024 * 1024;
        const blob = { path: 'a', sha256: SHA256, bytes, ext, local: null, pointed: true };
        assert.equal(await longest(() => uploadFile(clientWith(), { ...file, bytes, ext })), limit, `${ext} ${mib}`);
        assert.equal(await longest(() => ensureBlobs(clientWith(), [blob])), limit, `${ext} ${mib}, no copy`);
      }
    });

    test('each part that the server takes starts the time again', async () => {
      api.state.completion = VERIFYING;
      api.state.batchAnswers.set(SHA256, [{ status: 'uploading', retryAfter: 0.1 }]);
      api.state.intercept = async (request) => {
        if (/parts/.test(request)) await sleep(LIMIT_MS / 2);
      };
      const { error, ms } = await timed(upload({ maxWaitMs: LIMIT_MS }));
      assert.equal(error, null);
      assert.ok(ms > LIMIT_MS, 'sending alone took longer than the limit');
    });
  });

  describe('one running clock, with answers that are slow', () => {
    const MINUTE = 60_000;
    const ANSWER = 4 * MINUTE;
    const uploading = (received) => ({ status: 'uploading', retryAfter: 5, progress: { received, parts: 3 } });
    const href = `http://a.example/api/sites/${SITE}/files/uploads/up_1`;
    const missing = { status: 'missing', upload: { href, partBytes: PART_BYTES, nextPart: 1, parts: 3 } };

    /** Time that passes only here: a timer that is due next fires once nothing else is under way. */
    function fakeTime(context) {
      const timers = new Map();
      let [now, lastId] = [0, 0];
      context.mock.method(performance, 'now', () => now);
      const real = globalThis.setTimeout;
      context.mock.method(globalThis, 'setTimeout', (callback, ms = 0, ...args) => {
        // Connections that the tests before left open keep their own time.
        if (new Error().stack.includes('undici')) return real(callback, ms, ...args);
        timers.set((lastId += 1), { at: now + ms, callback });
        return lastId;
      });
      const { clearTimeout: clearReal } = globalThis;
      context.mock.method(globalThis, 'clearTimeout', (id) => timers.delete(id) || clearReal(id));
      const settled = async () => {
        for (let turn = 0; turn < 20; turn += 1) await new Promise((resolve) => setImmediate(resolve));
      };
      /** Runs the work to its end; how long it took, in minutes, and its error. */
      async function run(work) {
        let result = null;
        work.then(
          () => (result = { error: null }),
          (error) => (result = { error }),
        );
        for (let steps = 0; result === null && steps < 5000; steps += 1) {
          await settled();
          const [id, next] = [...timers].sort(([, a], [, b]) => a.at - b.at)[0] ?? [];
          if (result !== null || next === undefined) continue;
          timers.delete(id);
          now = Math.max(now, next.at);
          next.callback();
        }
        return { ...result, minutes: now / MINUTE };
      }
      return { run, pass: (ms) => new Promise((resolve) => setTimeout(resolve, ms)) };
    }

    /** A server whose every answer takes four minutes; `answer(request)`: { status, body }. */
    async function against(context, answer, blob = file) {
      const { run, pass } = fakeTime(context);
      const asked = [];
      const fetch = async (url, { method, body, signal }) => {
        if (body !== null && typeof body !== 'string') for await (const _piece of body);
        const request = `${method} ${new URL(url).pathname.split('/files')[1]}`;
        asked.push(request);
        const ended = new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
        await Promise.race([pass(ANSWER), ended]);
        const { status = 200, body: said } = answer(request, asked.length);
        return new Response(JSON.stringify(said), { status });
      };
      return {
        asked,
        ...(await run(uploadFile({ origin: 'http://a.example', site: SITE, token: TOKEN, fetch }, blob))),
      };
    }
    const batchOf = (answer) => ({ body: { objects: [{ sha256: SHA256, ...answer }] } });

    const TURNS = [
      ['uploading and missing', [uploading(1), missing], 'UPLOAD_WAIT_TIMEOUT'],
      ['verifying and missing', [VERIFYING, missing], 'FILE_CHECK_WAIT_TIMEOUT'],
      ['uploading, verifying and missing', [uploading(1), VERIFYING, missing], /_WAIT_TIMEOUT$/],
      ['uploads that begin anew', [uploading(1), uploading(2), missing], 'UPLOAD_WAIT_TIMEOUT'],
    ];
    for (const [name, answers, code] of TURNS) {
      test(`${name} in turn: over after the 30 minutes`, async (context) => {
        const waited = await against(context, (_request, count) => batchOf(answers[(count - 1) % answers.length]));
        assert.match(waited.error?.code ?? 'none', new RegExp(code));
        // The restarts are those of progress that was not seen before, in the first turn.
        assert.ok(waited.minutes >= 30 && waited.minutes <= 39, `${waited.minutes} minutes`);
        assert.deepEqual(new Set(waited.asked), new Set(['POST /batch']), 'nothing is sent');
      });
    }

    test('parts that the server does not take are no progress', async (context) => {
      const waited = await against(context, (request) => {
        if (request === 'POST /batch') return batchOf(missing);
        if (request.startsWith('GET')) return { body: { nextPart: 1 } };
        return { status: 422, body: { error: { code: 'PART_REJECTED', message: 'Again.' } } };
      });
      assert.equal(waited.error?.code, 'SERVER_TIMEOUT');
      assert.ok(waited.minutes >= 30 && waited.minutes <= 31, `${waited.minutes} minutes`);
    });

    test('each part that it takes starts the clock again, however slowly it answers', async (context) => {
      const parts = 20;
      const bytes = Buffer.alloc(parts * PART_BYTES, 3);
      const long = path.join(root, 'long.mp3');
      await writeFile(long, bytes);
      const held = await HeldFile.at(long);
      const blob = { path: long, held, sha256: sha256Of(bytes), bytes: bytes.length, ext: 'mp3' };
      let next = 1;
      const waited = await against(
        context,
        (request) => {
          if (request.endsWith('/complete')) return { body: { status: 'present' } };
          if (request.includes('/parts/')) next += 1;
          if (request !== 'POST /batch') return { body: { nextPart: next } };
          return { body: { objects: [{ ...missing, sha256: blob.sha256, upload: { ...missing.upload, parts } }] } };
        },
        blob,
      );
      assert.equal(waited.error, null);
      assert.equal(waited.minutes, (parts + 3) * 4);
    });
  });

  test('a request without an answer is given up, also outside a waiting phase', async () => {
    api.state.intercept = () => 'hold';
    const { error, ms } = await timed(upload({ answerMs: 200 }));
    assert.equal(error?.code, 'SERVER_TIMEOUT');
    assert.ok(ms < 200 + SLACK_MS);
  });

  describe('what comes between', () => {
    test('another client uploads the same file: waited for, and nothing is sent', async () => {
      const elsewhere = { status: 'uploading', retryAfter: 0, progress: { received: 1, parts: 3 } };
      api.state.batchAnswers.set(SHA256, [elsewhere, elsewhere, PRESENT]);
      const events = [];
      const { sent } = await upload({ onTransfer: (event) => events.push(event) });
      assert.equal(sent, 0);
      assert.deepEqual(events[0], { state: 'elsewhere', file: file.path, progress: { done: 1, total: 3 } });
      assert.equal(requests(/PUT/).length, 0);
    });

    test('answers that go back and forth end with the phase', async () => {
      const upload1 = { href: `${api.origin}/api/sites/${SITE}/files/uploads/up_1`, partBytes: PART_BYTES };
      const missing = { status: 'missing', upload: { ...upload1, nextPart: 1, parts: 3 } };
      const codes = { uploading: 'UPLOAD_WAIT_TIMEOUT', verifying: 'FILE_CHECK_WAIT_TIMEOUT' };
      for (const [status, code] of Object.entries(codes)) {
        let asked = 0;
        api.state.intercept = (request) => {
          if (!request.endsWith('/batch')) return undefined;
          asked += 1;
          if (asked > 60) return refused(400, 'FOR_EVER');
          const answer = asked % 2 === 1 ? { status, retryAfter: 0 } : missing;
          return { status: 200, body: { objects: [{ sha256: SHA256, ...answer }] } };
        };
        const waited = await timed(upload({ maxWaitMs: LIMIT_MS }));
        assert.equal(waited.error?.code, code);
        assertWithinLimit(waited);
        assert.equal(requests(/parts/).length, 0);
      }
    });

    test('a session that ended is replaced by a new one; what the server took is counted', async () => {
      api.state.intercept = (request) => {
        if (request.endsWith('up_1/parts/2')) api.state.sessions.delete('up_1');
      };
      const { sent } = await upload();
      assert.equal(sent, BYTES.length + PART_BYTES);
      assert.deepEqual(api.state.stored.get(`${SHA256}.mp3`), BYTES);
    });

    test('a session that ends again and again: an error, not a loop', async () => {
      api.state.intercept = (request) => {
        if (/parts\/1$/.test(request)) api.state.sessions.clear();
      };
      await assert.rejects(upload(), { code: 'UPLOAD_EXPIRED' });
      assert.equal(requests(/parts/).length, 3);
    });

    test('another process completed the session, or the answer of the completion was lost', async () => {
      const answers = [refused(409, 'UPLOAD_COMPLETE'), 'destroy', refused(502, 'BAD_GATEWAY')];
      for (const answer of answers) {
        api.reset();
        api.state.intercept = (request) => {
          if (!request.endsWith('/complete')) return undefined;
          api.state.stored.set(`${SHA256}.mp3`, BYTES);
          return answer;
        };
        assert.deepEqual(await upload({ pollMs: 5 }), { sent: BYTES.length });
        assert.equal(requests(/parts/).length, 3, 'no part is sent twice');
      }
    });

    test('two requests for one session at once: the client goes on from the part the server expects', async () => {
      let isFirst = true;
      api.state.intercept = (request) => {
        if (!request.endsWith('parts/2') || !isFirst) return undefined;
        isFirst = false;
        return refused(409, 'UPLOAD_CONFLICT');
      };
      assert.equal((await upload()).sent, BYTES.length);
    });

    test('a completion that another request got in the way of is asked again, a bounded number of times', async () => {
      const conflicts = async (count, more) => {
        api.reset();
        let left = count;
        api.state.intercept = (request) => {
          if (!request.endsWith('/complete') || left === 0) return undefined;
          left -= 1;
          return refused(409, 'UPLOAD_CONFLICT', more);
        };
        return timed(upload({ pollMs: 5 }));
      };
      assert.equal((await conflicts(1)).error, null);
      assert.equal((await conflicts(2, { nextPart: 4 })).error, null);
      assert.equal(requests(/parts/).length, 3, 'no part is sent twice');
      const endless = await conflicts(Infinity);
      assert.match(endless.error?.code ?? '', /UPLOAD_NO_PROGRESS|UPLOAD_CONFLICT/);
      assert.ok(requests(/complete$/).length <= 14);
    });

    test('a completion whose parts were lost meanwhile: the missing ones are sent again', async () => {
      let isFirst = true;
      api.state.intercept = (request) => {
        if (!request.endsWith('/complete') || !isFirst) return undefined;
        isFirst = false;
        api.state.sessions.get('up_1').parts.length = 1;
        return refused(409, 'UPLOAD_CONFLICT');
      };
      assert.equal((await upload({ pollMs: 5 })).sent, 2 * BYTES.length - PART_BYTES);
      assert.deepEqual(api.state.stored.get(`${SHA256}.mp3`), BYTES);
    });

    test('a question about a running check that fails on its way is asked again', async () => {
      api.state.batchAnswers.set(SHA256, [VERIFYING, VERIFYING, PRESENT]);
      api.state.intercept = () => {
        if (api.state.requests.length === 2) return 'destroy';
        return api.state.requests.length === 3 ? refused(502, 'BAD_GATEWAY') : undefined;
      };
      assert.deepEqual(await upload(), { sent: 0 });
    });
  });

  test('a check without a verdict in a request is an answer: the file is not sent again', async () => {
    api.state.intercept = (request) => (request.endsWith('/complete') ? refused(503, 'FILE_CHECK_TIMEOUT') : undefined);
    await assert.rejects(upload(), { code: 'FILE_CHECK_TIMEOUT' });
    assert.equal(requests(/complete$/).length, 1);
  });

  describe('the answers about a stored file', () => {
    const busy = { status: 'unverified', code: 'FILE_CHECK_BUSY', message: 'Busy.', retryAfter: 0 };
    const unknown = { status: 'unverified', retryAfter: 0 };
    const unfinished = { status: 'unverified', code: 'CHECK_UNFINISHED', message: 'Out of time.' };
    const refusal = { status: 'refused', code: 'CONTENT_DATA_INVALID', message: 'Damaged.' };

    /** Gives `answers` to the batch and records which operation each question was. */
    function answering(answers) {
      api.reset();
      api.state.batchAnswers.set(SHA256, [...answers]);
      const operations = [];
      api.state.intercept = (_request, body) => void operations.push(JSON.parse(body.toString()).operation);
      return operations;
    }

    test('the upload batch is asked until a check runs, then `check` only', async () => {
      const operations = answering([unknown, busy, VERIFYING, unknown, busy, PRESENT]);
      const states = [];
      const { sent } = await upload({ onTransfer: ({ state }) => states.push(state) });
      assert.equal(sent, 0);
      assert.deepEqual(operations, ['upload', 'upload', 'upload', 'check', 'check', 'check']);
      assert.deepEqual(states, ['checking', 'queued', 'checking', 'checking', 'queued']);
    });

    test('a refusal and a check without a verdict end the wait', async () => {
      answering([VERIFYING, refusal]);
      await assert.rejects(upload(), { code: 'CONTENT_DATA_INVALID', detail: 'Damaged.' });
      answering([VERIFYING, unfinished]);
      await assert.rejects(upload(), { code: 'CHECK_UNFINISHED', detail: 'Out of time.' });
    });

    describe('without the file here', () => {
      const blob = { path: 'a.mp3', sha256: SHA256, bytes: BYTES.length, ext: 'mp3', local: null, pointed: true };
      async function outcomeOf(answers) {
        const operations = answering(answers);
        const { outcomes } = await ensureBlobs(clientWith({ maxWaitMs: LIMIT_MS }), [blob]);
        const { state, code } = outcomes[0];
        assert.equal(requests(/PUT/).length, 0);
        return { state, code, operations };
      }

      test('a running check is waited for with `check` only', async () => {
        const found = await outcomeOf([VERIFYING, unknown, VERIFYING, PRESENT]);
        assert.deepEqual(found, { state: 'present', code: undefined, operations: Array(4).fill('check') });
      });

      test('a file that nobody checks: the upload batch starts its check', async () => {
        for (const first of [unknown, busy, unfinished]) {
          const { state, operations } = await outcomeOf([first, busy, VERIFYING, PRESENT]);
          assert.equal(state, 'present');
          assert.deepEqual(operations, ['check', 'upload', 'upload', 'check']);
        }
      });

      test('a refusal, no verdict, and the end of the wait are outcomes of this file', async () => {
        assert.equal((await outcomeOf([VERIFYING, refusal])).state, 'refused');
        const ended = await outcomeOf([VERIFYING, unfinished]);
        assert.deepEqual([ended.state, ended.code], ['unverified', 'CHECK_UNFINISHED']);
        const endless = await outcomeOf(Array.from({ length: 1000 }, () => VERIFYING));
        assert.deepEqual([endless.state, endless.code], ['unverified', 'FILE_CHECK_WAIT_TIMEOUT']);
        assert.equal((await outcomeOf([unknown, { status: 'refused', ...refusal }])).state, 'refused');
      });
    });
  });
});
