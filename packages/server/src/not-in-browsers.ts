// What a bundler for browsers gets in place of a module that signs with a private key (the "browser" condition of
// "exports"). It exports nothing, so a build that imports a name of that module fails; one that does not fails here.
throw new Error('This module of @foliwake/server signs with a private key: import it on the server only.');

export {};
