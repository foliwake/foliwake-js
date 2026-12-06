// Which environment variable names a config may give as a credential: the engine's rule
// (src/sites/credential-env.ts), reduced to what an app needs. The engine's CLI passes its full rule
// (`envNameProblem`) on top of this one.
//
// A config file names both an origin and the variable whose value is sent there, so a cloned repository's
// file must not be able to name a secret of Foliwake itself (FOLIWAKE_TOKEN, the CI key): the own-prefix
// rule below is the engine's, with the engine's own list of variables.

const NAME = /^[A-Z_][A-Z0-9_]{0,127}$/;
const SYSTEM_NAMES = new Set([
  'PATH', 'HOME', 'USER', 'USERNAME', 'LOGNAME', 'SHELL', 'PWD', 'OLDPWD', 'TMPDIR', 'TMP', 'TEMP', 'TERM', 'TERM_PROGRAM', 'LANG', 'LANGUAGE', 'TZ',
  'EDITOR', 'VISUAL', 'PAGER', 'HOSTNAME', 'HOST', 'MAIL', 'DISPLAY', 'COLUMNS', 'LINES', 'SHLVL', 'CI', 'NODE_OPTIONS', 'NODE_PATH', 'NODE_ENV',
  'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'ALL_PROXY', 'ENV', 'PROMPT_COMMAND', 'IFS', 'CDPATH', 'MANPATH', 'INFOPATH', 'CLASSPATH', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'CURL_CA_BUNDLE',
]);
const SYSTEM_PREFIXES = ['SSH_', 'LC_', 'XDG_', 'DYLD_', 'LD_', 'GIT_', 'NODE_', 'NPM_CONFIG_', 'YARN_', 'PNPM_', 'PYTHON', 'PIP_', 'RUBY', 'GEM_', 'BUNDLE_', 'PERL5', 'PERL_', 'JAVA_', '_JAVA_', 'JDK_', 'BASH_', 'ZSH', 'DOCKER_', 'KUBE', 'SUDO_', 'GPG_', 'GNUPG', 'NEXT_PUBLIC_', 'VITE_'];

/** The prefix of Foliwake's own variables. */
const OWN_PREFIX = 'FOLIWAKE_';

/**
 * Every variable the engine reads for itself (without the prefix): never a credential a config may name. The
 * engine's site-credential defaults (FOLIWAKE_PREVIEW_TOKEN, FOLIWAKE_S3_ACCESS_KEY, …) are not in it.
 */
const ENGINE_VARIABLES: ReadonlySet<string> = new Set([
  'CREDENTIALS_DIR', 'PUBLIC_SITE_PORT', 'GOOGLE_OAUTH_CLIENT_ID', 'GOOGLE_OAUTH_CLIENT_SECRET', 'ACME_EMAIL',
  'ADMIN_CHECK_TIMEOUT_MS', 'ADMIN_DRAFTS_DIR', 'ADMIN_HIDE_LOGIN_LINK', 'ADMIN_LOCK_WAIT_MS',
  'ADMIN_OPERATION_TIMEOUT_MS', 'ADMIN_PORT', 'ADMIN_REFRESH_TIMEOUT_MS', 'ADMIN_SYNC_TIMEOUT_MS',
  'ADMIN_TIMINGS_DIR', 'ADMIN_TOKEN', 'AUTH_ADAPTER', 'AUTH_SECRET', 'CACHE_BACKEND', 'CACHE_URL', 'CACHE_VCL_OUTPUT',
  'CAPABILITY_CACHE_TTL_MS', 'CLOUD_ORIGIN', 'CONFIG', 'CONFIG_DIR', 'DATA_DIR', 'DEFAULT_BRANCH', 'DEV_LISTEN_HOST',
  'DOMAIN', 'ENGINE_REVISION', 'ENVIRONMENT', 'HISTORY_DOMAIN', 'HISTORY_PORT', 'HOST_LEDGER_DIR',
  'INTEGRATION_TIMINGS_DIR', 'KEYCHAIN_SERVICE', 'LISTEN_HOST', 'LIVE_PORT', 'LOCK_WAIT_MS', 'MAIL', 'MAIL_FROM',
  'ORIGIN_PORT', 'OWNER_EMAIL', 'PLUGINS', 'PORT', 'PREVIEW_PORT', 'PREVIEW_SECRET', 'PUBLIC_ORIGIN', 'REMOTE',
  'RESCAN_INTERVAL_MS', 'RESEND_API_KEY', 'REVIEW_HOST', 'S3_BUCKET', 'S3_ENDPOINT', 'S3_REGION', 'S3_TIMEOUT_MS',
  'SERVER', 'SITES_RECONCILE_MS', 'SETTLE_DELAY_MS', 'SOURCE_MIN_FREE_BYTES', 'STATE_DIR', 'STORAGE_BUCKET',
  'STORAGE_CREATE_BUCKETS', 'STORAGE_ENDPOINT', 'STORAGE_REGION', 'STORE_CONCURRENCY', 'TIMINGS', 'TIMINGS_FILE',
  'TOKEN', 'TRACE_ORIGIN_RATIO', 'TRACE_STORE_REQUESTS', 'TRUST_PROXY', 'WATCH_POLLING',
]);

/** True for a variable Foliwake reads for itself, such as FOLIWAKE_TOKEN (the CI key). */
function isOwnVariable(name: string): boolean {
  return name.startsWith(OWN_PREFIX) && ENGINE_VARIABLES.has(name.slice(OWN_PREFIX.length));
}

/** Why `name` (a well-formed variable name) is one of Foliwake's own variables, or null. */
function ownVariableProblem(name: string, what: string): string | null {
  if (!isOwnVariable(name)) return null;
  return (
    `${what}: ${name} is one of Foliwake's own variables, and a site credential may not be read from it ` +
    '(its value would be sent to the site the configuration names). ' +
    'Use a variable of its own, such as MYSITE_PREVIEW_PASSWORD.'
  );
}

function isSystemVariable(name: string): boolean {
  return SYSTEM_NAMES.has(name) || SYSTEM_PREFIXES.some((prefix) => name.startsWith(prefix));
}

/**
 * Why `name` cannot name a credential, or null: not a variable name, one of Foliwake's own variables, or a
 * system or browser-exposed one (NEXT_PUBLIC_, VITE_).
 */
export function basicEnvNameProblem(name: unknown, what: string): string | null {
  if (typeof name !== 'string' || !NAME.test(name)) {
    return `${what}: give the NAME of an environment variable (capital letters, digits and _), not the secret itself.`;
  }
  const own = ownVariableProblem(name, what);
  if (own) return own;
  if (isSystemVariable(name)) {
    return `${what}: ${name} is a system or browser-exposed variable, not a credential; use a variable of its own.`;
  }
  return null;
}
