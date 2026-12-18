// What the cookbook looked like the last time this device was online, kept in localStorage.
// The app shows it the moment it opens and refreshes it in the background, so opening never waits for the network
// (and the recipes can still be read without a connection).
import type { Recipe } from "./types";

const KEY = "kookboek-cache-v1";

export type Snapshot = {
  /** Whose device this is: the snapshot is only used for this user. */
  uid: string;
  name: string;
  recipes?: Recipe[];
  /** Recipe ids. */
  favs?: string[];
  /** User id → display name. */
  names?: Record<string, string>;
};

let memo: Snapshot | null | undefined;

export function readSnapshot(): Snapshot | null {
  if (memo !== undefined) return memo;
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? "null") as Snapshot | null;
    memo = s && typeof s.uid === "string" && s.uid && typeof s.name === "string" && s.name ? s : null;
  } catch {
    memo = null;
  }
  return memo;
}

/** Adds to the snapshot. A different `uid` starts a new one: nobody gets to see another member's leftovers. */
export function writeSnapshot(part: Partial<Snapshot>) {
  const current = readSnapshot();
  const next = { ...(part.uid && current?.uid !== part.uid ? {} : current), ...part } as Snapshot;
  if (!next.uid || !next.name) return;
  memo = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // Storage is full or blocked: the app works without it, it just opens slower.
  }
}

export function clearSnapshot() {
  memo = null;
  try {
    localStorage.removeItem(KEY);
  } catch {
    // Nothing to do.
  }
}
