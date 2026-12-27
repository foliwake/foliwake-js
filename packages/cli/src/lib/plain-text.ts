// Text of a server, a file or a command line on its way to a terminal.

/** What moves the cursor of a terminal, hides text or turns its direction; a line end and a tab stay. */
const CONTROLS = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g;

/** The text with a mark in place of each such character: it cannot steer the terminal, and is no longer exact. */
export const harmless = (text: string): string => text.replace(CONTROLS, '\ufffd');

/** Whether the text reaches a terminal as it is. */
export const isPrintable = (text: string): boolean => harmless(text) === text;
