// The page and the command: the state comes over one connection, which also tells the command that the page is open;
// every change is one request, whose answer has the new state.
//
// A change is made when the person acts, with its values and the revision that was in sight then; nothing of it is read
// from the page later. When its turn comes, only changes of this page that were asked for before it may have happened
// since. Otherwise it is dropped, and the person is told.

/** Something was not done as asked; the message is for the person. */
export class Refused extends Error {
  constructor({ code, message }) {
    super(message);
    this.code = code;
  }
}

const STALE = {
  code: 'stale',
  message: 'Something changed before this was done, so it was left. The page has the new state: look, and do it again.',
};
const NO_ANSWER = { code: 'gone', message: 'The review does not answer. Is it still running in the terminal?' };

export class Connection {
  constructor({ onAbout, onState, onLost, onOver }) {
    this.revision = 0;
    /** The revision that each change of this page left, by the one it was made on. */
    this.ownSteps = new Map();
    /** The requests of this page, one after the other. */
    this.turn = Promise.resolve();
    this.onState = onState;
    this.source = new EventSource('/events');
    this.source.addEventListener('about', ({ data }) => onAbout(JSON.parse(data)));
    this.source.addEventListener('state', ({ data }) => this.take(JSON.parse(data)));
    this.source.addEventListener('error', onLost);
    this.source.addEventListener('over', () => {
      this.source.close();
      onOver();
    });
  }

  /** An answer and a message of the connection may cross: the older state is not shown. */
  take(state) {
    if (state.revision < this.revision) return;
    this.revision = state.revision;
    this.onState(state);
  }

  /** `revision`: the state that was in sight when the person acted. */
  ask(change, body = {}, revision = this.revision) {
    const done = this.turn.then(() => this.sendInTurn(change, body, revision));
    this.turn = done.catch(() => undefined);
    return done;
  }

  async sendInTurn(change, body, seen) {
    const revision = this.afterOwnSteps(seen);
    const needsState = change !== 'look'; // to read everything again is right on any state
    if (needsState && revision !== this.revision) throw new Refused(STALE);
    const answer = await this.send(change, { ...body, revision });
    const left = answer.state.revision;
    if (needsState && left === revision + 1) this.ownSteps.set(revision, left);
    return answer;
  }

  /** The revision that this page's own changes made of `seen`. */
  afterOwnSteps(seen) {
    let revision = seen;
    while (this.ownSteps.has(revision)) revision = this.ownSteps.get(revision);
    return revision;
  }

  async send(change, body) {
    const headers = { 'Content-Type': 'application/json' };
    const request = { method: 'POST', headers, body: JSON.stringify(body) };
    const answer = await fetch(`/api/${change}`, request).catch(() => null);
    if (answer === null || !answer.headers.get('content-type')?.startsWith('application/json')) {
      throw new Refused(NO_ANSWER);
    }
    const { state, refused, ...more } = await answer.json();
    this.take(state);
    if (refused) throw new Refused(refused);
    return { ...more, state };
  }
}
