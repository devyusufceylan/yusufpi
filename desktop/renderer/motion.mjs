// Message entrances are the only motion left in the renderer: the working and state
// marks are plain CSS dots, and nothing celebrates a finished turn.
export const ENTRANCE_VARIANTS = Object.freeze(['rise', 'stamp', 'turn']);

export function createMotion({ random = Math.random, reducedMotion = () => globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ?? false } = {}) {
  let lastEntrance;
  const enteredAsks = new WeakSet();

  function pick(pool, previous) {
    const index = pool.indexOf(previous);
    const draw = Math.floor(random() * (pool.length - Number(index >= 0)));
    return pool[index >= 0 && draw >= index ? draw + 1 : draw];
  }

  function entranceClass(message, live) {
    if (!live || message.kind !== 'user' || !message.optimistic || enteredAsks.has(message)) return '';
    enteredAsks.add(message);
    if (reducedMotion()) return '';
    lastEntrance = pick(ENTRANCE_VARIANTS, lastEntrance);
    return ` motion-ask-${lastEntrance}`;
  }

  return { entranceClass };
}

export const motion = createMotion();
