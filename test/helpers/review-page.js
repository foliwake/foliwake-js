// `foliwake asset review` in a process of its own, and a browser made by hand that talks to its page: it can leave out
// or change what a real one always sends (Host, Origin, the cookie).
import http from 'node:http';

const WAIT_MS = 20_000;
const ADDRESS = /http:\/\/127\.0\.0\.1:\d+\/start\?code=[\w-]+/g;

/** The promise, or a failure that names `what` when it takes too long. */
export function within(promise, what) {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`waited too long for ${what}`)), WAIT_MS);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

/** One request, with exactly these headers besides Host. */
export function rawRequest(url, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const request = http.request(url, { method, headers, agent: false }, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => {
        const bytes = Buffer.concat(chunks);
        resolve({ status: response.statusCode, headers: response.headers, bytes, text: bytes.toString('utf8') });
      });
      response.on('error', reject);
    });
    request.on('error', reject);
    request.end(body);
  });
}

/** Starts the command in `folder` (batch-project.js) with `--no-open`. Every test ends it with `stop()`. */
export async function startReview(folder, ...args) {
  const child = folder.begin('review', '--no-open', ...args);
  let [stdout, stderr] = ['', ''];
  const hearers = new Set();
  child.stdout.on('data', (chunk) => (stdout += chunk));
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
    for (const hear of hearers) hear();
  });
  const ended = new Promise((resolve) => {
    child.on('close', (code, signal) => resolve({ code, signal, stdout, stderr }));
  });

  const addresses = () => stderr.match(ADDRESS) ?? [];
  /** The nth address that the terminal shows. */
  const address = (nth = 1) =>
    within(
      new Promise((resolve, reject) => {
        const look = () => addresses().length >= nth && resolve(addresses()[nth - 1]);
        hearers.add(look);
        void ended.then(() => reject(new Error(`it ended: ${stderr}`)));
        look();
      }),
      `address ${nth}: ${stderr}`,
    );

  return {
    address,
    ended: () => within(ended, 'the end of the review'),
    interrupt: () => child.kill('SIGINT'),
    async stop() {
      child.kill('SIGKILL');
      await ended;
    },
  };
}

/** The page as a browser has it once it was let in. */
export async function enterReview(address) {
  const { origin } = new URL(address);
  const entry = await rawRequest(address);
  const [cookie] = (entry.headers['set-cookie']?.[0] ?? '').split(';');
  const own = { cookie, origin, 'content-type': 'application/json' };
  let state = null;
  let about = null;
  const hearers = new Set();

  const take = (next) => {
    if (state === null || next.revision >= state.revision) state = next;
    for (const hear of hearers) hear();
  };
  const get = (path, headers = { cookie }) => rawRequest(`${origin}${path}`, { headers });
  /** A change made on the state this page has, unless `body` names another revision. */
  async function post(change, body = {}, headers = own) {
    const text = JSON.stringify({ revision: state?.revision, ...body });
    const answer = await rawRequest(`${origin}/api/${change}`, { method: 'POST', headers, body: text });
    const json = answer.headers['content-type'] === 'application/json' ? JSON.parse(answer.text) : null;
    if (json !== null) take(json.state);
    return { ...answer, json, refused: json?.refused?.code ?? null };
  }

  const stream = http.get(`${origin}/events`, { headers: { cookie }, agent: false }, (response) => {
    let text = '';
    response.setEncoding('utf8');
    response.on('data', (chunk) => {
      const messages = (text + chunk).split('\n\n');
      text = messages.pop();
      for (const message of messages) {
        const [, event, data] = /^event: (\w+)\ndata: (.*)$/s.exec(message) ?? [];
        if (event === 'state') take(JSON.parse(data));
        if (event === 'about') about = JSON.parse(data);
      }
    });
    response.on('error', () => undefined);
  });
  stream.on('error', () => undefined);

  /** Waits until the state is as `isSo` says. */
  const until = (isSo, what) =>
    within(
      new Promise((resolve) => {
        const look = () => state !== null && isSo(state) && resolve(state);
        hearers.add(look);
        look();
      }),
      what,
    );
  await until(() => true, 'the first state');

  const card = (name) => state.cards.find((each) => each.name === name);
  /** Loads the sides of a card as the page does. */
  async function look(name) {
    const { seal, current } = card(name);
    const sides = current === null ? ['draft'] : ['draft', 'current'];
    const answers = [];
    for (const side of sides) answers.push(await get(`/files/${seal}/${side}`));
    return { sides, answers };
  }
  const decide = (name, decision, more = {}) =>
    post('decide', { seal: card(name).seal, decision, shown: ['draft', 'current'], severalPages: false, ...more });

  return {
    ...{ origin, cookie, own, entry, get, post, until, card, look, decide },
    state: () => state,
    about: () => about,
    async choose(name, more) {
      await look(name);
      return decide(name, 'chosen', more);
    },
    /** Checks and writes what is chosen. */
    async write(allPages = false) {
      const checked = await post('check');
      if (checked.refused !== null) return checked;
      return post('write', { proposal: checked.json.state.proposal.id, allPages });
    },
    leave: () => stream.destroy(),
  };
}
