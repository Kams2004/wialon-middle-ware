"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { bridge } from "@/lib/api";
import { seedAddresses } from "@/lib/places";
import type { Overview } from "@/lib/types";

export const REFRESH_MS = 15_000;

interface Ctx {
  data: Overview | null;
  error: string | null;
  updatedAt: number | null;
  refresh: () => Promise<void>;
  tick: number;            // increments on every refresh: other widgets refresh with it
}

const OverviewCtx = createContext<Ctx>({ data: null, error: null, updatedAt: null, refresh: async () => {}, tick: 0 });

export function OverviewProvider({ children }: { children: React.ReactNode }) {
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const [tick, setTick] = useState(0);
  const busy = useRef(false);

  const refresh = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      const o = await bridge<Overview>("monitor/api/overview");
      seedAddresses(o.devices.flatMap((d) => (d.position ? [d.position] : [])));
      setData(o);
      setError(null);
      setUpdatedAt(Date.now());
    } catch (e) {
      setError((e as Error).message);
    } finally {
      busy.current = false;
      setTick((t) => t + 1);
    }
  }, []);

  useEffect(() => {
    refresh();
    const id = setInterval(() => { if (!document.hidden) refresh(); }, REFRESH_MS);
    const onVis = () => { if (!document.hidden) refresh(); };
    document.addEventListener("visibilitychange", onVis);
    return () => { clearInterval(id); document.removeEventListener("visibilitychange", onVis); };
  }, [refresh]);

  return <OverviewCtx.Provider value={{ data, error, updatedAt, refresh, tick }}>{children}</OverviewCtx.Provider>;
}

export const useOverview = () => useContext(OverviewCtx);
