// The page and the command: the state comes over one connection, which also tells the command that the page is open;
// every change is one request, whose answer has the new state.

/** Something was not done as asked; the message is for the person. */
export class Refused extends Error {
  constructor({ code, message }) {
    super(message);
    this.code = code;
  }
}

const NO_ANSWER = { code: 'gone', message: 'The review does not answer. Is it still running in the terminal?' };

export class Connection {
  constructor({ onAbout, onState, onLost, onOver }) {
    this.revision = 0;
    /** The requests of this page, one after the other: each is made on the state that the one before it left. */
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

  /** `body.revision`: the state that the person decided on, when that may be an earlier one than the page has now. */
  ask(change, body = {}) {
    const done = this.turn.then(() => this.send(change, { revision: this.revision, ...body }));
    this.turn = done.catch(() => undefined);
    return done;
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
    return more;
  }
}
