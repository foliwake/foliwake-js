// A fake `docker` for the unit tests of `foliwake docker` (packages/cli/src/docker/): an in-memory engine with
// containers and volumes that answers the calls the commands make (`ps`, `inspect`, `volume`,
// `pull`, `compose … up|logs|start|stop|restart|down`, `exec`, `image inspect`), creating containers
// from the instance's real compose.yaml and .env the way Compose would. Every call is recorded
// (arguments and the environment it got) so tests can check what was passed and what was not.
// Ported from the engine's test/docker/fake-docker.js with the `docker` commands.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import YAML from 'yaml';

import { clientEnv } from '../../packages/cli/dist/docker/runner.js';
import { copyOutSettings, runEngine } from './fake-engine.js';
import { isRemoteCommand, runRemoteEngine } from './fake-remote-engine.js';

export const LINK = 'http://localhost:8080/auth/api/magic-link/verify?token=fake-one-time-token';

/** The mode of a file of this computer; null: it is one of a helper. */
const modeOf = (file) => (existsSync(file) ? statSync(file).mode & 0o777 : null);

/** The environment that the docker process of a call gets (execDocker); null: that of this process. */
const seenEnv = ({ env }) => (env ? clientEnv(env) : null);

const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' });
const fail = (stderr, code = 1) => ({ code, stdout: '', stderr });

/** Whether `docker compose` is on this computer: then the fake asks it for `config` (it needs no engine). */
export const REAL_COMPOSE = spawnSync('docker', ['compose', 'version'], { stdio: 'ignore' }).status === 0;

/** The index of the first quote `quote` in `text` from `from` that no backslash escapes, or -1. */
function closingQuote(text, quote, from) {
  for (let i = from; i < text.length; i++) {
    if (text[i] === '\\') i++;
    else if (text[i] === quote) return i;
  }
  return -1;
}

/**
 * A model of how Compose reads .env, for the containers the fake creates: bare values; 'single
 * quotes' (literal but \\', and over several lines until the closing quote); "double quotes" with
 * \\" and \\\\. Not a full parser: `config` asks real Compose when it is installed.
 */
function parseDotenv(text) {
  const values = {};
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(lines[i]);
    if (!match) continue;
    let raw = match[2];
    const quote = raw[0] === "'" || raw[0] === '"' ? raw[0] : null;
    if (!quote) {
      values[match[1]] = raw;
      continue;
    }
    while (closingQuote(raw, quote, 1) === -1 && i + 1 < lines.length) {
      i++;
      raw += `\n${lines[i]}`;
    }
    const end = closingQuote(raw, quote, 1);
    assert.notEqual(end, -1, `the fake cannot model an unclosed quote: ${match[1]}`);
    const inner = raw.slice(1, end);
    values[match[1]] = quote === "'" ? inner.replace(/\\'/g, "'") : inner.replace(/\\(["\\])/g, '$1');
  }
  return values;
}

/** `docker inspect`'s NetworkSettings.Ports of a fixture's [{port, host?, containerPort?}]. */
function publishedPorts(ports) {
  const result = {};
  for (const published of ports) {
    const key = `${published.containerPort ?? 8080}/tcp`;
    result[key] = [{ HostIp: published.host ?? '127.0.0.1', HostPort: String(published.port) }];
  }
  return result;
}

/** Compose-style ${VAR:-default} substitution from the .env values. */
const substitute = (text, values) =>
  String(text).replace(/\$\{([A-Z0-9_]+)(?::-([^}]*))?\}/g, (_, key, fallback) => values[key] || fallback || '');

/** The platform the fake engine pulls for when none is named. */
const HOST_PLATFORM = 'linux/arm64';

function manifestPlatform(platform) {
  const [os, architecture] = platform.split('/');
  return { os, architecture };
}

/** The digest of an image in its registry, by its id on this engine. */
export const digestOf = (id, repository = 'ghcr.io/foliwake/foliwake') =>
  `${repository}@sha256:${createHash('sha256').update(id).digest('hex')}`;

export class FakeDocker {
  constructor({
    compose = 'v2.29.1',
    server = true,
    images = { 'ghcr.io/foliwake/foliwake:main': 'sha256:aaaa1111' },
  } = {}) {
    this.composeVersion = compose;
    this.server = server;
    this.images = { ...images };
    /** Every image id the engine has had (a pulled-over image stays, untagged, with its digest). */
    this.seen = new Set(Object.values(images));
    /** Registry digests by image id: only images that came from a registry (a ref with a `/`) have one. */
    this.digests = new Map();
    for (const [ref, id] of Object.entries(images)) this.noteDigest(ref, id);
    this.containers = [];
    this.volumes = [];
    this.networks = [];
    this.calls = [];
    /** The stderr of every `docker pull`, or of the images that `pullFailsFor` names only. */
    this.pullFails = null;
    this.pullFailsFor = null;
    /** `docker pull` never ends (a test stops it with a signal). */
    this.pullHangs = false;
    /** The verbs of a helper (`start`, `cp`) that never end; `hung`: the signals they got. */
    this.helperHangs = null;
    this.hung = [];
    /** The platform of an image by its id (default: HOST_PLATFORM). */
    this.platforms = new Map();
    /** An engine that keeps an image for several platforms under one id: the platforms by the id; null: it does not. */
    this.kept = null;
    /** Images that `compose up` had to download itself, which nobody would see. */
    this.pulledByUp = [];
    this.upFails = null;
    this.pullTo = null;
    this.configFails = null;
    /** Values Compose is made to read differently from the file (a test of the CLI's check after a write). */
    this.configOverrides = null;
    /** Where the engine is, as the Docker context says; null: it does not. */
    this.engineHost = 'unix:///var/run/docker.sock';
    /** The images (names or ids) whose engine archives a whole instance; the others are older engines. */
    this.newEngines = new Set();
    /** Whether those engines also know encrypted copies in a bucket (fake-remote-engine.js). */
    this.knowsCopies = true;
    /** What `data compare` answers. */
    this.compared = ok('mytest live: the same, r1\n');
    /** What is in each data volume, as one text; a new volume has nothing. */
    this.data = new Map();
    /** The stderr of `docker rm`, of a helper that stays. */
    this.removalFails = null;
    /** `compose up` switches the containers and then fails, as when it is stopped or the server gets not healthy. */
    this.upFailsAfterSwitch = null;
    /** `compose up` is stopped with both servers there; the new one is in this state (`created`: it never ran). */
    this.upLeavesBoth = null;
    /** What `varnishadm storage.list` answers in the Varnish of an instance; null: as the server's rules ask for. */
    this.storages = null;
  }

  /** Whether the engine in this image knows archives of a whole instance; asked by a name or by an id. */
  isNewEngine(image) {
    return this.newEngines.has(image) || this.newEngines.has(this.images[image]);
  }

  noteDigest(ref, id) {
    if (!ref.includes('/')) return;
    const repository = ref.replace(/:[^/:]+$/, '');
    this.digests.set(id, digestOf(id, repository));
  }

  /** A container of an instance as a test fixture (labels, env, ports). */
  addContainer(options) {
    const {
      project,
      role = 'server',
      state = 'running',
      health = 'healthy',
      env = [],
      ports = [],
      labels = {},
      ours = true,
    } = options;
    const service = options.service ?? (role === 'jaeger' ? 'jaeger' : 'foliwake');
    const image = options.image ?? 'ghcr.io/foliwake/foliwake:main';
    const id = `c${this.containers.length + 1}`.padEnd(12, '0');
    const instanceLabels = {
      'dev.foliwake.instance': project,
      'dev.foliwake.role': role,
      'dev.foliwake.traces': 'none',
      'dev.foliwake.cli': '0.0.0',
    };
    const allLabels = {
      'com.docker.compose.project': project,
      'com.docker.compose.service': service,
      ...(ours ? instanceLabels : {}),
      ...labels,
    };
    const stateFields = { Status: state, StartedAt: '2026-11-13T10:00:00Z' };
    if (health) stateFields.Health = { Status: health };
    this.containers.push({
      Id: id,
      Name: `/${project}-${service}-1`,
      Image: this.images[image] ?? (this.seen.has(image) ? image : 'sha256:unknown'),
      Config: { Image: image, Labels: allLabels, Env: env },
      State: stateFields,
      NetworkSettings: { Ports: publishedPorts(ports) },
    });
    return id;
  }

  addNetwork(name, labels = {}) {
    this.networks.push({ Name: name, Labels: labels });
  }

  addVolume(name, labels = {}) {
    this.volumes.push({ Name: name, Labels: labels });
  }

  get runner() {
    return {
      run: async (args, call = {}) => {
        this.calls.push({ args: [...args], env: seenEnv(call) });
        if (args[0] === 'cp') this.copyingTo = args.at(-1);
        if (this.helperHangs === args[0]) return this.hang(call.signal);
        return this.handle([...args], call.env);
      },
      runNow: (args) => {
        this.calls.push({ args: [...args], env: null, now: true });
        return this.handle([...args]);
      },
      attached: async (args, call = {}) => {
        this.calls.push({ args: [...args], env: seenEnv(call), attached: true });
        return this.handle([...args], call.env).code;
      },
      shown: async (args, call = {}) => {
        this.calls.push({ args: [...args], env: seenEnv(call), shown: true });
        return this.handle([...args], call.env);
      },
    };
  }

  hang(signal) {
    this.hung.push(signal);
    return new Promise(() => {});
  }

  matches(labels, filter) {
    const [key, value] = filter.replace(/^label=/, '').split(/=(.*)/s);
    return labels && Object.hasOwn(labels, key) && (value === undefined || labels[key] === value);
  }

  labelText(labels) {
    return Object.entries(labels ?? {})
      .map(([k, v]) => `${k}=${v}`)
      .join(',');
  }

  handle(args, env) {
    const [first, second] = args;
    if (first === 'version') {
      if (!this.server) return fail('Cannot connect to the Docker daemon');
      return ok(JSON.stringify({ Client: {}, Server: { Version: '29.0.0' } }));
    }
    if (first === 'pull') return this.pull(args.at(-1), args.includes('--platform') ? args.at(-2) : HOST_PLATFORM);
    // `foliwake dev` in Docker: the throwaway container of the engine's dev; nothing to model, it ends at once.
    if (first === 'run' && args.includes('--help')) {
      const isNew = this.isNewEngine(args[args.indexOf('data') - 1]);
      if (args.includes('backup-send')) {
        if (this.probeFails) return fail('killed', this.probeFails);
        return isNew && this.knowsCopies ? ok('--settings=<value>\n') : fail('Command data:backup-send not found.', 2);
      }
      return ok(`USAGE\n  $ foliwake data backup --out=<value>${isNew ? ' [--instance=<value>]' : ''}\n`);
    }
    if (first === 'run') return ok();
    if (first === 'ps') {
      const at = args.indexOf('--filter');
      const shown =
        at === -1 ? this.containers : this.containers.filter((c) => this.matches(c.Config.Labels, args[at + 1]));
      const rows = shown.map((c) => ({ ID: c.Id, Names: c.Name.slice(1), Labels: this.labelText(c.Config.Labels) }));
      return ok(rows.map((row) => JSON.stringify(row)).join('\n'));
    }
    if (first === 'network' && second === 'rm') {
      this.networks = this.networks.filter((n) => n.Name !== args[2]);
      return ok(args[2]);
    }
    if (first === 'network' && second === 'ls') {
      return ok(
        this.networks.map((n) => JSON.stringify({ Name: n.Name, Labels: this.labelText(n.Labels) })).join('\n'),
      );
    }
    if (first === 'container' && args.includes('--size')) return ok(String(this.sizeOfHelper ?? ''));
    if (first === 'container' && second === 'inspect')
      return ok(JSON.stringify(args.slice(2).map((id) => this.containers.find((c) => c.Id === id))));
    if (first === 'volume' && second === 'ls') {
      const at = args.indexOf('--filter');
      const list = at === -1 ? this.volumes : this.volumes.filter((v) => this.matches(v.Labels, args[at + 1]));
      return ok(list.map((v) => JSON.stringify({ Name: v.Name, Labels: this.labelText(v.Labels) })).join('\n'));
    }
    if (first === 'volume' && second === 'inspect')
      return ok(JSON.stringify(args.slice(2).map((name) => this.volumes.find((v) => v.Name === name))));
    if (first === 'volume' && second === 'create') {
      const labels = args.filter((_, i) => args[i - 1] === '--label').map((label) => label.split('='));
      this.onVolumeCreate?.();
      // Docker answers the same for a volume that is there, and leaves it and its labels as they are.
      const isThere = this.volumes.some((v) => v.Name === args.at(-1));
      if (!isThere) this.addVolume(args.at(-1), Object.fromEntries(labels));
      return ok(args.at(-1));
    }
    if (first === 'context') return this.engineHost === null ? fail('no context') : ok(this.contextJson());
    if (first === 'volume' && second === 'rm') {
      this.volumes = this.volumes.filter((v) => v.Name !== args[2]);
      this.data.delete(args[2]);
      return ok(args[2]);
    }
    if (first === 'image' && second === 'inspect') {
      const ref = args.at(-1);
      const id = this.images[ref] ?? (this.seen.has(ref) ? ref : null);
      if (!id) return fail(`No such image: ${ref}`);
      if (!args.includes('json')) return ok(id);
      if (this.inspectFails) return ok('[]');
      if (args.includes('--platform')) return this.inspectFor(id, args[args.indexOf('--platform') + 1]);
      const digest = this.digests.get(id);
      const [Os, Architecture] = this.platformOf(id).split('/');
      return ok(JSON.stringify([{ Id: id, Os, Architecture, RepoDigests: digest ? [digest] : [] }]));
    }
    if (first === 'exec' && args.at(-1) === 'compare') return this.compared;
    if (first === 'exec' && args.at(-1).endsWith('storage.list')) return this.storages ?? this.storagesByRules(args[1]);
    if (first === 'exec') {
      const email = args[args.indexOf('--email') + 1];
      return ok(`One-time sign-in link for ${email} (15 minutes): ${LINK}\n`);
    }
    if (first === 'compose') return this.compose(args.slice(1), env);
    if (['create', 'start', 'cp', 'rm'].includes(first)) return this.helper(args);
    return fail(`fake docker: unexpected ${args.join(' ')}`);
  }

  /** Varnish has a storage for slices when the server of its instance writes rules that name one. */
  storagesByRules(varnishId) {
    const projectOf = (container) => container.Config.Labels['com.docker.compose.project'];
    const project = projectOf(this.containers.find(({ Id }) => Id === varnishId));
    const ofInstance = this.containers.filter((container) => projectOf(container) === project);
    const isNamed = ofInstance.some(({ Config }) => Config.Env.includes('FOLIWAKE_CACHE_SLICE_STORAGE=slices'));
    const names = ['storage.Transient', 'storage.s0', ...(isNamed ? ['storage.slices'] : [])];
    return ok(`Storage devices:\n${names.map((name) => `\t${name} = malloc\n`).join('')}`);
  }

  contextJson() {
    const docker = { Host: this.engineHost, SkipTLSVerify: this.skipsTls ?? false };
    return JSON.stringify([{ Name: 'default', Endpoints: { docker }, TLSMaterial: this.tlsMaterial ?? {} }], null, 4);
  }

  /** `image inspect --platform`: the image of that platform, whose id is no name to find an image by. */
  inspectFor(id, platform) {
    if (!this.kept) return fail('unknown flag: --platform');
    if (!this.kept.get(id)?.includes(platform)) return fail(`does not provide the specified platform (${platform})`);
    const [Os, Architecture] = platform.split('/');
    return ok(JSON.stringify([{ Id: `sha256:manifest-${Architecture}`, Os, Architecture, RepoDigests: [] }]));
  }

  hasPlatform(id, platform) {
    return this.kept ? (this.kept.get(id) ?? [HOST_PLATFORM]).includes(platform) : this.platformOf(id) === platform;
  }

  /** The engine keeps every platform it pulls, beside those it has. */
  keep(id, platform) {
    this.kept.set(id, [...new Set([...(this.kept.get(id) ?? []), platform])]);
  }

  /** `docker pull <image>`: the image is on the engine afterwards, as `pullTo` when its tag has moved. */
  pull(image, platform) {
    if (this.pullHangs) return new Promise(() => {});
    if (this.pullFails && (this.pullFailsFor ?? image) === image) return fail(this.pullFails);
    const isOther = !this.kept && this.images[image] && this.platformOf(this.images[image]) !== platform;
    if (!this.images[image] || isOther || (this.pullTo && !image.includes('@'))) this.addImage(image);
    if (this.kept) this.keep(this.images[image], platform);
    else this.platforms.set(this.images[image], platform);
    return ok(image);
  }

  platformOf(id) {
    return this.platforms.get(id) ?? HOST_PLATFORM;
  }

  addImage(image) {
    const isPinned = image.includes('@');
    const known = [...this.digests].find(([, digest]) => digest === image)?.[0];
    const id = (isPinned ? known : this.pullTo) ?? `sha256:pulled-${this.seen.size}`;
    this.images[image] = id;
    this.seen.add(id);
    if (isPinned) this.digests.set(id, image);
    else this.noteDigest(image, id);
  }

  /**
   * The helper containers of `docker backup|restore` (src/docker/backup.ts): `create` records one with its
   * command, `start -a` runs it (fake-engine.js; `helperFails`: its stderr), `cp` moves its files.
   */
  helper(args) {
    const [verb] = args;
    this.helpers ??= new Map();
    if (verb === 'create') {
      const name = args[args.indexOf('--name') + 1];
      const image = args[args.indexOf('data') - 1];
      if (args.includes('data') && !this.images[image] && !this.seen.has(image)) return fail(`No such image: ${image}`);
      this.helpers.set(name, { args: args.slice(1), started: false, removed: false, files: {} });
      return ok(name);
    }
    if (verb === 'start') {
      const helper = this.helpers.get(args.at(-1));
      if (!helper) return fail(`No such container: ${args.at(-1)}`);
      helper.started = true;
      this.onHelperStart?.(helper);
      if (this.helperFails) return fail(this.helperFails);
      if (isRemoteCommand(helper)) return runRemoteEngine(this, helper);
      const problem = runEngine(this, helper);
      return problem === null ? ok('done\n') : fail(problem);
    }
    if (verb === 'cp') {
      const [from, to] = args.slice(1);
      this.copied = [...(this.copied ?? []), { from, to, mode: modeOf(from) }];
      return this.copyFile(from, to);
    }
    const helper = this.helpers.get(args.at(-1));
    if (!helper || helper.removed) return fail(`No such container: ${args.at(-1)}`);
    if (this.removalFails) return fail(this.removalFails);
    helper.removed = true;
    return ok(args.at(-1));
  }

  /** `docker cp`: into a helper, or an archive or a folder with settings (`/.`) out of one. */
  copyFile(from, to) {
    const [target, inside] = to.split(':/');
    if (this.helpers.has(target)) {
      this.helpers.get(target).files[`/${inside}`] = readFileSync(from);
      return ok();
    }
    const [source, file] = from.split(':/');
    const { files } = this.helpers.get(source);
    if (this.copyOutFails) return fail(this.copyOutFails);
    if (file.endsWith('/.')) copyOutSettings(files, to);
    else if (files[`/${file}`] === undefined) return fail(`Could not find the file /${file} in container`);
    else writeFileSync(to, files[`/${file}`]);
    return ok();
  }

  compose(args, env) {
    if (args[0] === 'version') {
      if (!this.composeVersion) return fail("docker: 'compose' is not a docker command.");
      return ok(JSON.stringify({ version: this.composeVersion }));
    }
    const project = args[args.indexOf('-p') + 1];
    const file = args.includes('-f') ? args[args.indexOf('-f') + 1] : null;
    const envFile = args.includes('--env-file') ? args[args.indexOf('--env-file') + 1] : null;
    const verbs = ['up', 'logs', 'start', 'stop', 'restart', 'down', 'config', 'exec', 'run'];
    const takesValue = ['-p', '-f', '--env-file', '--project-directory'];
    const verb = args.find((word, i) => verbs.includes(word) && !takesValue.includes(args[i - 1]));
    if (verb === 'config') return this.config(args, file, envFile, env);
    if (verb === 'run') return this.compared;
    if (verb === 'exec') {
      this.execs = [...(this.execs ?? []), args.slice(args.indexOf('exec') + 1)];
      return this.execFails ? fail(this.execFails) : ok('mytest: refreshed\n');
    }
    if (verb === 'up') {
      if (this.upFails) return fail(this.upFails);
      const values = parseDotenv(readFileSync(envFile, 'utf8'));
      const missing = this.missingImage(file, values, env);
      if (missing && args.includes('never')) return fail(missing);
      const old = this.containers.filter((c) => c.Config.Labels['com.docker.compose.project'] === project);
      const up = this.up(project, file, values, this.askedPlatform(values, env) || HOST_PLATFORM);
      if (this.upLeavesBoth) return this.keepOld(old);
      return this.upFailsAfterSwitch ? fail(this.upFailsAfterSwitch) : up;
    }
    const mine = this.containers.filter((c) => c.Config.Labels['com.docker.compose.project'] === project);
    if (verb === 'logs') {
      const lines = [
        'Foliwake is ready at http://localhost:8080/ (listening on 0.0.0.0:8080; data in /data)',
        'Owner you@example.com: one-time sign-in link ' +
          `(15 minutes; a new one at every start until the owner has signed in): ${LINK}`,
        'CLI: foliwake login http://localhost:8080',
      ];
      return ok(`${lines.join('\n')}\n`);
    }
    if (verb === 'stop') for (const c of mine) c.State.Status = 'exited';
    if (verb === 'start' || verb === 'restart') for (const c of mine) c.State.Status = 'running';
    if (verb === 'down') {
      this.containers = this.containers.filter((c) => !mine.includes(c));
      this.networks = this.networks.filter((n) => n.Labels['com.docker.compose.project'] !== project);
    }
    return ok();
  }

  /** `compose config --format json`: real Compose's answer when it is installed, else the fake's model. */
  config(args, file, envFile, env) {
    if (this.configFails) return fail(this.configFails);
    const answer = REAL_COMPOSE ? this.realConfig(args, env) : this.modelConfig(file, envFile);
    if (answer.code !== 0 || !this.configOverrides) return answer;
    const config = JSON.parse(answer.stdout);
    Object.assign(config.services.foliwake.environment, this.configOverrides);
    return ok(JSON.stringify(config));
  }

  realConfig(args, env) {
    try {
      return ok(
        execFileSync('docker', ['compose', ...args], {
          env: env ?? process.env,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        }),
      );
    } catch (error) {
      return fail(String(error.stderr ?? error.message));
    }
  }

  modelConfig(file, envFile) {
    const compose = YAML.parse(readFileSync(file, 'utf8'), { merge: true });
    const values = parseDotenv(readFileSync(envFile, 'utf8'));
    const services = {};
    for (const [service, spec] of Object.entries(compose.services)) {
      const environment = {};
      for (const entry of this.serviceEnv(spec, values, path.dirname(file))) {
        const at = entry.indexOf('=');
        environment[entry.slice(0, at)] = entry.slice(at + 1).replaceAll('$', '$$$$');
      }
      services[service] = { environment };
    }
    return ok(JSON.stringify({ services }));
  }

  /** As Compose: env_file entries first (relative to the project folder), `environment` wins. */
  serviceEnv(spec, values, folder) {
    const env = {};
    for (const file of spec.env_file ?? [])
      Object.assign(env, parseDotenv(readFileSync(path.join(folder, file), 'utf8')));
    for (const [key, value] of Object.entries(spec.environment ?? {})) env[key] = substitute(value, values);
    return Object.entries(env).map(([key, value]) => `${key}=${value}`);
  }

  askedPlatform(values, env = {}) {
    return 'DOCKER_DEFAULT_PLATFORM' in env ? env.DOCKER_DEFAULT_PLATFORM : values.DOCKER_DEFAULT_PLATFORM;
  }

  /** What `up --pull never` says about an image the engine lacks for the platform; null: it has them all. */
  missingImage(file, values, env) {
    const platform = this.askedPlatform(values, env);
    const { services } = YAML.parse(readFileSync(file, 'utf8'), { merge: true });
    for (const spec of Object.values(services)) {
      const image = substitute(spec.image, values);
      const id = this.images[image] ?? (this.seen.has(image) ? image : null);
      if (!id) return `No such image: ${image}`;
      if (platform && !this.hasPlatform(id, platform)) return `${image} does not match the platform ${platform}`;
    }
    return null;
  }

  /** What an `up` that was stopped leaves: the new containers, which Docker lists first, and the old ones, stopped. */
  keepOld(old) {
    for (const container of this.containers) {
      const isNeverRun = this.upLeavesBoth === 'created';
      Object.assign(container, { Id: `new-${container.Id}`, Name: `/abc_${container.Name.slice(1)}` });
      container.State.Status = this.upLeavesBoth;
      container.State.StartedAt = isNeverRun ? '0001-01-01T00:00:00Z' : '2026-11-14T10:00:00Z';
    }
    for (const container of old) container.State.Status = 'exited';
    this.containers.push(...old);
    return fail('stopped');
  }

  up(project, file, values, platform) {
    const compose = YAML.parse(readFileSync(file, 'utf8'), { merge: true });
    this.containers = this.containers.filter((c) => c.Config.Labels['com.docker.compose.project'] !== project);
    for (const [service, spec] of Object.entries(compose.services)) {
      const image = substitute(spec.image, values);
      if (!this.images[image] && !this.seen.has(image)) this.pulledByUp.push(image);
      const env = this.serviceEnv(spec, values, path.dirname(file));
      const ports = (spec.ports ?? []).map((text) => {
        const [host, port, inner] = substitute(text, values).split(':');
        return { host, port: Number(port), containerPort: Number(inner) };
      });
      const role = spec.labels['dev.foliwake.role'];
      this.addContainer({ project, service, role, image, env, ports, labels: spec.labels });
      if (this.kept) this.containers.at(-1).ImageManifestDescriptor = { platform: manifestPlatform(platform) };
    }
    for (const [name, spec] of Object.entries(compose.volumes ?? {})) {
      const volume = `${project}_${name}`;
      if (this.volumes.some((v) => v.Name === volume)) continue;
      this.addVolume(volume, { 'com.docker.compose.project': project, ...(spec?.labels ?? {}) });
    }
    const data = `${project}_data`;
    if (!this.data.has(data)) this.data.set(data, `data that ${project} made`);
    const network = `${project}_default`;
    if (!this.networks.some((n) => n.Name === network)) {
      this.addNetwork(network, { 'com.docker.compose.project': project, ...(compose.networks?.default?.labels ?? {}) });
    }
    return ok();
  }
}

/** A context for the commands: the fake engine, a temporary settings folder, captured output. */
export function fakeContext({
  docker = new FakeDocker(),
  interactive = false,
  answers = [],
  env = {},
  busy = [],
} = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'foliwake-docker-test-'));
  const out = [];
  const err = [];
  const asked = [];
  const notes = [];
  const next = (message) => {
    asked.push(message);
    if (!answers.length) throw new Error(`unexpected question: ${message}`);
    return answers.shift();
  };
  const ctx = {
    docker: docker.runner,
    env: { FOLIWAKE_CONFIG_DIR: dir, PATH: process.env.PATH, ...env },
    out: (line = '') => out.push(line),
    err: (line = '') => err.push(line),
    interactive,
    prompts: { input: process.stdin, output: process.stdout },
    cliVersion: '0.0.0-test',
    portFree: async (_host, port) => !busy.includes(port),
    openBrowser: (url) => out.push(`(browser) ${url}`),
    asker: {
      intro: () => {},
      note: (title, lines) => void notes.push([title, ...lines]),
      text: async (message, { initial } = {}) => {
        const value = next(message);
        return value === '' && initial !== undefined ? initial : value;
      },
      secret: async (message) => next(message),
      select: async (message) => next(message),
      confirm: async (message) => next(message),
    },
  };
  return {
    ctx,
    docker,
    dir,
    out,
    err,
    asked,
    notes,
    text: () => [...out, ...err].join('\n'),
    remove: () => rmSync(dir, { recursive: true, force: true }),
  };
}
