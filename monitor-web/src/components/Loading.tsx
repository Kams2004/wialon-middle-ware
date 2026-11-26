"use client";

import { useOverview } from "./OverviewProvider";

export function LoadingState() {
  const { error } = useOverview();
  return (
    <div className="state-box">
      {error ? <><b>Cannot reach the bridge</b><span className="muted">{error}</span></> : <span className="muted">Loading…</span>}
    </div>
  );
}
