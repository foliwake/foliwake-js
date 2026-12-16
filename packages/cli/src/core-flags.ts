// The texts of the flags core commands share (core-command.ts): with the engine's runtime registered a command also
// runs on this computer, so its flags say more.
import { Flags } from '@oclif/core';

import { localRuntime } from './local-runtime.js';
import { COMMAND } from './settings.js';

/**
 * What a command that needs the engine says, with exit 2. A Foliwake server in Docker (`docker install`) has the
 * engine inside: `docker exec` runs a command there, with the server's own configuration.
 */
export const NEEDS_ENGINE =
  'needs the Foliwake engine: the engine checkout on this computer, or the engine inside a Foliwake server in ' +
  `Docker (\`${COMMAND} docker exec -- <command>\`, with the server's own configuration).`;

/** Registered before oclif loads the commands, so flags read it when this module loads. */
export const ENGINE = localRuntime() !== null;

/** With the engine: a flag of local mode. Alone: accepted, hidden, and answered with NEEDS_ENGINE. */
export const localFlag = (name: string, description: string, alone: string) =>
  ENGINE
    ? Flags.string({ description, name })
    : Flags.string({ description: `${alone} (${NEEDS_ENGINE.replace(/\.$/, '')})`, hidden: true, name });

const SERVER_DEFAULT =
  "default: the folder's .foliwake/connection.json, then $FOLIWAKE_SERVER, then your default server";

export const SERVER_FLAG = ENGINE
  ? `call this Foliwake server (origin or host) instead of the local configuration (${SERVER_DEFAULT})`
  : `call this Foliwake server (origin or host; ${SERVER_DEFAULT})`;

export const SITE_FLAG = ENGINE
  ? 'site id (default: the site this folder is linked to, else the only site of the configuration or server)'
  : 'site id (default: the site this folder is linked to, else the only site on the server)';
