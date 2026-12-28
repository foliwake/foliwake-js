// When something on the page comes into sight: to load what is near, and to know what the person could really see.
import { painted } from './dom.js';

/** Below the line on top, at least half of it. */
const IN_SIGHT = { rootMargin: '-57px 0px 0px 0px', threshold: 0.5 };
/** What is this far from the window begins to load. */
const NEAR = { rootMargin: '600px', threshold: 0 };

class Sight {
  acts = new Map();

  constructor(options) {
    this.part = options.threshold;
    this.observer = new IntersectionObserver((entries) => this.look(entries), options);
  }

  /** Calls `act` once, when the element comes into sight. */
  watch(element, act) {
    this.observer.unobserve(element);
    this.acts.set(element, act);
    this.observer.observe(element);
  }

  look(entries) {
    for (const { isIntersecting, intersectionRatio, target } of entries) {
      const act = this.acts.get(target);
      if (!act || !isIntersecting || intersectionRatio < this.part) continue;
      this.acts.delete(target);
      this.observer.unobserve(target);
      act();
    }
  }

  stop() {
    this.observer.disconnect();
    this.acts.clear();
  }
}

export const nearSight = () => new Sight(NEAR);

/** The sides of cards that a view showed: decoded, and on the screen. Each view has its own, and begins with none. */
export class Seen {
  sides = new Map();
  sight = new Sight(IN_SIGHT);

  /** `place` holds the decoded side; `act` is called when it was seen. */
  watch(place, { seal }, side, act) {
    this.sight.watch(place, async () => {
      await painted();
      if (!place.isConnected) return;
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
