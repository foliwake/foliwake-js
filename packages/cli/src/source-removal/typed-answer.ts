// One question in a terminal that is answered by typing a word.
import { isCancel, text } from '@clack/prompts';

import { questionStreams } from '../terminal.js';

/** Resolves when nothing is left to wait for: the terminal was closed, and the question will never be answered. */
const closed = (): { over: Promise<null>; forget: () => void } => {
  let resolve: () => void = () => {};
  const over = new Promise<null>((done) => (resolve = () => done(null)));
  process.once('beforeExit', resolve);
  return { over, forget: () => process.off('beforeExit', resolve) };
};

/** What was typed; null: the question was cancelled, or the terminal was closed. */
export async function typedAnswer(message: string, placeholder: string): Promise<string | null> {
  const { over, forget } = closed();
  try {
    const answer = await Promise.race([text({ ...questionStreams(), message, placeholder }), over]);
    return answer === null || isCancel(answer) ? null : String(answer ?? '').trim();
  } finally {
    forget();
  }
}
