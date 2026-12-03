// The check of a trace URL template (FOLIWAKE_TRACE_URL_TEMPLATE) that `docker install` and `configure`
// write: the same rule as the engine's (src/observability/trace-link.ts there), which reads the value.

const PLACEHOLDER = '{traceId}';

/** The template with `{traceId}` replaced by `digit` 32 times, as a URL; null when it is none. */
function sampleUrl(parts: readonly string[], digit: string): URL | null {
  try {
    return new URL(parts.join(digit.repeat(32)));
  } catch {
    return null;
  }
}

/**
 * Why `template` is no usable trace URL template, or null when it is one: an http or https URL with
 * `{traceId}` exactly once (outside its host) and no other placeholder, no space, user name or password.
 */
export function traceUrlTemplateProblem(template: string): string | null {
  const parts = template.split(PLACEHOLDER);
  if (parts.length !== 2) return `it must hold ${PLACEHOLDER} exactly once`;
  if (/[{}]/.test(parts.join(''))) return `${PLACEHOLDER} must be its only placeholder`;
  if (/\s/.test(template)) return 'it must not hold spaces';
  const one = sampleUrl(parts, '1');
  const other = sampleUrl(parts, 'f');
  if (!one || !other) return 'it is not a URL';
  if (one.protocol !== 'http:' && one.protocol !== 'https:') return 'it must be an http or https URL';
  if (one.username !== '' || one.password !== '') return 'it must not hold a user name or password';
  if (one.origin !== other.origin) return `${PLACEHOLDER} must not be part of its host`;
  return null;
}
