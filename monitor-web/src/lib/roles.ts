// Account roles, shared by the browser and the server.
export type Role = "viewer" | "operator" | "admin";
export const ROLE_RANK: Record<Role, number> = { viewer: 0, operator: 1, admin: 2 };

export interface SessionUser {
  username: string;
  name: string;
  role: Role;
  version: number;
  mustChange: boolean;
}

export const ROLE_INFO: Record<Role, { label: string; help: string }> = {
  viewer: { label: "Viewer", help: "Sees everything, changes nothing" },
  operator: { label: "Operator", help: "Also runs Wialon checks and recovery, renames Tags, edits the allowlist" },
  admin: { label: "Admin", help: "Also manages accounts" },
};
