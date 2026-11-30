"use client";

import { useSyncExternalStore } from "react";
import { bridge } from "./api";
import type { Address } from "./types";

// Street addresses known in this browser, keyed like the bridge's ~11 m grid.
const known = new Map<string, Address>();
const wanted = new Map<string, { lat: number; lon: number; tries: number }>();
const listeners = new Set<() => void>();
let version = 0;
let timer: ReturnType<typeof setTimeout> | null = null;
let disabled = false;

export const placeKey = (lat: number, lon: number) => `${lat.toFixed(4)},${lon.toFixed(4)}`;

function changed() {
  version++;
  listeners.forEach((l) => l());
}

/** The address of a position: an Address when known (short is null where there is none), undefined while unknown. */
export function addressOf(lat: number | null | undefined, lon: number | null | undefined): Address | undefined {
  return lat == null || lon == null ? undefined : known.get(placeKey(lat, lon));
}

/** Remember addresses the bridge already sent along with positions. */
export function seedAddresses(points: Array<{ lat: number | null; lon: number | null; address?: Address | null }>) {
  let added = false;
  for (const p of points) {
    if (p.address && p.lat != null && p.lon != null && !known.has(placeKey(p.lat, p.lon))) {
      known.set(placeKey(p.lat, p.lon), p.address);
      added = true;
    }
  }
  if (added) changed();
}

/** Ask for the addresses of these positions (the ones on screen); they arrive in the background. */
export function requestAddresses(points: Array<{ lat: number | null; lon: number | null }>) {
  if (disabled) return;
  for (const p of points) {
    if (p.lat == null || p.lon == null) continue;
    const k = placeKey(p.lat, p.lon);
    if (!known.has(k) && !wanted.has(k)) wanted.set(k, { lat: p.lat, lon: p.lon, tries: 0 });
  }
  schedule(250);
}

function schedule(ms: number) {
  if (timer || !wanted.size) return;
  timer = setTimeout(flush, ms);
}

async function flush() {
  timer = null;
  const batch = [...wanted.entries()].slice(0, 300);
  if (!batch.length) return;
  try {
    const r = await bridge<{ enabled: boolean; addresses: Array<Address | null> }>("monitor/api/places",
      { method: "POST", body: { points: batch.map(([, p]) => [p.lat, p.lon]) } });
    if (!r.enabled) { disabled = true; wanted.clear(); return; }
    let added = false;
    r.addresses.forEach((a, i) => {
      const [k, p] = batch[i];
      if (a) { known.set(k, a); wanted.delete(k); added = true; }
      else if (++p.tries > 40) wanted.delete(k);          // give up after ~2 minutes; asked again when shown again
    });
    if (added) changed();
  } catch { /* the bridge is unreachable: try again later */ }
  schedule(3000);                                           // the bridge resolves about one per second
}

/** Re-render when new addresses arrive. */
export function useAddresses(): number {
  return useSyncExternalStore(
    (l) => { listeners.add(l); return () => { listeners.delete(l); }; },
    () => version, () => 0);
}
