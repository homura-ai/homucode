import { Atom, AtomRegistry } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import {
  createLaunchHomeReadyAtom,
  createLaunchSplashHomeRows,
  splashCanHide,
} from "./home-launch-splash";

const launched = {
  preferencesReady: true,
  shellCachesRead: true,
  homeRowsPending: false,
  waitEnded: false,
};

it.each([
  {
    name: "hides when the cached shells are read and no rows wait for layout",
    input: launched,
    hides: true,
  },
  {
    name: "stops waiting for rows at the limit",
    input: { ...launched, homeRowsPending: true, waitEnded: true },
    hides: true,
  },
])("the launch splash $name", ({ input, hides }) => {
  expect(splashCanHide(input)).toBe(hides);
});

it("the launch splash is held only while a Home list has rows to lay out", () => {
  const rows = createLaunchSplashHomeRows();
  const onChange = vi.fn();
  rows.subscribe(onChange);

  const release = rows.hold();
  expect(rows.pending()).toBe(true);
  // The server answered with no rows, or the list unmounted, before its first layout.
  release();
  expect(rows.pending(), "a list that lost its rows releases the splash").toBe(false);
  expect(onChange).toHaveBeenCalledTimes(2);

  const releaseLater = rows.hold();
  const releaseOther = rows.hold();
  releaseLater();
  release();
  expect(rows.pending(), "another list still has rows to lay out").toBe(true);

  rows.settle();
  expect(rows.pending()).toBe(false);
  releaseOther();
  rows.hold();
  expect(rows.pending(), "a list that mounts after the launch holds nothing").toBe(false);
});

it("builds Home after all launch caches arrive and never holds it again", () => {
  const registry = AtomRegistry.make();
  const cacheCount = Atom.make(0);
  const cachesRead = Atom.make((get) => get(cacheCount) === 3);
  const waitEnded = Atom.make(false);
  const ready = createLaunchHomeReadyAtom(cachesRead, waitEnded);
  const release = registry.mount(ready);
  try {
    expect(registry.get(ready)).toBe(false);
    registry.set(cacheCount, 1);
    expect(registry.get(ready)).toBe(false);
    registry.set(cacheCount, 2);
    expect(registry.get(ready)).toBe(false);
    registry.set(cacheCount, 3);
    expect(registry.get(ready)).toBe(true);
    registry.set(cacheCount, 0);
    expect(registry.get(ready)).toBe(true);

    const timedOut = createLaunchHomeReadyAtom(cachesRead, waitEnded);
    expect(registry.get(timedOut)).toBe(false);
    registry.set(waitEnded, true);
    expect(registry.get(timedOut)).toBe(true);
  } finally {
    release();
    registry.dispose();
  }
});
