"use client";

import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { bridge } from "@/lib/api";
import { ROLE_RANK, type Role, type SessionUser } from "@/lib/roles";
export { ROLE_INFO } from "@/lib/roles";

interface Ctx {
  user: SessionUser;
  /** the signed-in account has at least this role */
  can: (role: Role) => boolean;
  /** re-read the account from the bridge (after a password or role change) */
  reload: () => Promise<void>;
}

const SessionCtx = createContext<Ctx | null>(null);

export function SessionProvider({ user: initial, children }: { user: SessionUser; children: React.ReactNode }) {
  const [user, setUser] = useState(initial);
  const reload = useCallback(async () => {
    try {
      const me = await bridge<{ name: string; role: Role; must_change: boolean }>("monitor/api/me");
      setUser((u) => ({ ...u, name: me.name, role: me.role, mustChange: me.must_change }));
    } catch { /* keep what the cookie says */ }
  }, []);
  // the cookie may be days old: an admin may have changed the role or name since
  useEffect(() => { reload(); }, [reload]);
  const can = useCallback((role: Role) => ROLE_RANK[user.role] >= ROLE_RANK[role], [user.role]);
  return <SessionCtx.Provider value={{ user, can, reload }}>{children}</SessionCtx.Provider>;
}

export function useSession(): Ctx {
  const c = useContext(SessionCtx);
  if (!c) throw new Error("useSession outside SessionProvider");
  return c;
}
