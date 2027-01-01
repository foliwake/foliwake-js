// The platform of an instance's containers (DOCKER_DEFAULT_PLATFORM, such as `linux/amd64`), as Compose resolves it,
// and whether an image on the engine is for it.
import type { DockerContext } from './context.js';

const KEY = 'DOCKER_DEFAULT_PLATFORM';

/** The environment of this command wins over the instance's .env, also when it is empty there. `''`: none is named. */
export const composePlatform = ({ env }: Pick<DockerContext, 'env'>, dotenv: Record<string, string>): string =>
  (KEY in env ? env[KEY] : dotenv[KEY]) ?? '';

const SYSTEMS = new Set(['linux', 'windows', 'darwin', 'freebsd']);
const ARCHITECTURES: Readonly<Record<string, string>> = { x86_64: 'amd64', aarch64: 'arm64' };
/** The variant that an architecture without one means. */
const USUAL_VARIANTS: Readonly<Record<string, string>> = { amd64: 'v1', arm64: 'v8' };

export type Platform = readonly [os: string, architecture: string, variant: string];

/** `linux/arm64/v8`, `arm64` or `linux` as its three parts; `''` for what is not named. */
function partsOf(platform: string): Platform {
  const parts = platform.toLowerCase().split('/');
  if (!SYSTEMS.has(parts[0] ?? '')) parts.unshift('linux');
  const [os = '', architecture = '', variant = ''] = parts;
  return [os, ARCHITECTURES[architecture] ?? architecture, variant];
}

/** Whether an image for `image` is one for the platform `wanted`; a part that is not named fits any. */
export function isPlatform(wanted: string, image: Platform): boolean {
  const [os, architecture, variant] = partsOf(wanted);
  const usual = USUAL_VARIANTS[architecture] ?? '';
  const fits = (want: string, has: string): boolean => want === '' || want === has;
  return fits(os, image[0]) && fits(architecture, image[1]) && fits(variant, image[2] || usual);
}

/** Whether two platforms, each as Docker names it, can be the same; `''` is not named and fits any. */
export const isSamePlatform = (one: string, two: string): boolean =>
  one === '' || two === '' || isPlatform(one, partsOf(two));
