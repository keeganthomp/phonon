import { createComputed, createEffect, on, type Accessor } from "solid-js";

const reduce = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)");
export const reducedMotion = () => !!reduce?.matches;

const settle = { duration: 420, easing: "cubic-bezier(0.2, 0.72, 0.2, 1)" };

// Play the page's entrance once. Later layout changes have their own motion.
export async function arrive(root: HTMLElement) {
  root.classList.add("arriving");
  await Promise.allSettled(
    root.getAnimations({ subtree: true }).map((entrance) => entrance.finished),
  );
  root.classList.remove("arriving");
}

// Read the page just before a change reaches it, then play once it has. Solid
// runs computations before it touches the DOM and effects after.
function across<T>(
  change: Accessor<unknown>,
  read: () => T,
  play: (before: T) => void,
) {
  let before: T;
  createComputed(on(change, () => void (before = read()), { defer: true }));
  createEffect(
    on(change, () => reducedMotion() || play(before), { defer: true }),
  );
}

// Carry elements from where they were to their new layout. Only transforms
// animate, so the page lays out once. An interrupted glide starts from the
// position on screen.
export function glide(change: Accessor<unknown>, items: () => Element[]) {
  const running = new WeakMap<Element, Animation>();
  across(
    change,
    () => new Map(items().map((el) => [el, el.getBoundingClientRect()])),
    (before) => {
      for (const el of before.keys()) running.get(el)?.cancel();
      const moves = [...before].map(
        ([el, from]) => [el, from, el.getBoundingClientRect()] as const,
      );
      for (const [el, from, to] of moves) {
        if (!from.height || !to.height) continue;
        if (from.top === to.top && from.height === to.height) continue;
        const animation = el.animate(
          {
            transformOrigin: ["0 0", "0 0"],
            transform: [
              `translateY(${from.top - to.top}px) scaleY(${from.height / to.height})`,
              "none",
            ],
          },
          settle,
        );
        running.set(el, animation);
      }
    },
  );
}

// Ease a panel between the heights of its old and new contents.
export function resize(change: Accessor<unknown>, panel: () => HTMLElement) {
  across(
    change,
    () => panel().offsetHeight,
    (before) => {
      const el = panel();
      const after = el.offsetHeight;
      if (before === after) return;
      el.animate(
        {
          height: [before + "px", after + "px"],
          overflow: ["hidden", "hidden"],
        },
        { ...settle, duration: 260 },
      );
    },
  );
}
