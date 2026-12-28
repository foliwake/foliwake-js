// When something on the page comes into sight: to load what is near, and to know what the person could really see.
import { painted } from './dom.js';

const STEPS = Array.from({ length: 21 }, (_, at) => at / 20);

/** The window below the line on top, however high that is now. */
function belowTop() {
  const { offsetHeight } = document.getElementById('top');
  return { rootMargin: `${-offsetHeight}px 0px 0px 0px`, threshold: STEPS };
}

/** What is this far from the window begins to load. */
const near = () => ({ rootMargin: '600px', threshold: 0 });

/** At least half of it; of something larger than the window, so much that it fills half of the window. */
function isMostlyVisible({ intersectionRect, boundingClientRect, rootBounds }) {
  const most = (side) => Math.min(boundingClientRect[side], rootBounds[side]);
  const visible = intersectionRect.width * intersectionRect.height;
  return visible > 0 && visible >= (most('width') * most('height')) / 2;
}

class Sight {
  acts = new Map();

  constructor(optionsNow, isEnough) {
    this.optionsNow = optionsNow;
    this.isEnough = isEnough;
    this.begin();
    window.addEventListener('resize', this.begin);
  }

  begin = () => {
    this.observer?.disconnect();
    this.observer = new IntersectionObserver((entries) => this.look(entries), this.optionsNow());
    for (const element of this.acts.keys()) this.observer.observe(element);
  };

  /** Calls `act` once, when the element comes into sight. */
  watch(element, act) {
    this.observer.unobserve(element);
    this.acts.set(element, act);
    this.observer.observe(element);
  }

  look(entries) {
    for (const entry of entries) {
      const { isIntersecting, target } = entry;
      const act = this.acts.get(target);
      if (!act || !isIntersecting || !this.isEnough(entry)) continue;
      this.acts.delete(target);
      this.observer.unobserve(target);
      act();
    }
  }

  stop() {
    window.removeEventListener('resize', this.begin);
    this.observer.disconnect();
    this.acts.clear();
  }
}

export const nearSight = () => new Sight(near, () => true);

/** The sides of cards that a view showed: decoded, and on the screen. Each view has its own, and begins with none. */
export class Seen {
  sides = new Map();
  sight = new Sight(belowTop, isMostlyVisible);

  /** `element` is the decoded picture itself; `act` is called when it was seen. */
  watch(element, { seal }, side, act) {
    this.sight.watch(element, async () => {
      await painted();
      if (!element.isConnected) return;
      this.sides.set(seal, (this.sides.get(seal) ?? new Set()).add(side));
      act();
    });
  }

  of({ seal }) {
    return [...(this.sides.get(seal) ?? [])];
  }

  stop() {
    this.sight.stop();
  }
}
