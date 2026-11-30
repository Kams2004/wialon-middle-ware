export type Link = "linked" | "not_linked" | "unknown" | "not_allowed";
export type Comm = "active" | "silent" | "never";

/** a street address: `short` is null where the map knows no address */
export interface Address { short: string | null; full: string | null }

export interface Position {
  address?: Address | null;     // undefined/null: not looked up yet
  t: number; lat: number; lon: number; speed: number | null; course: number | null;
  status: "pending" | "sent" | "rejected" | "expired"; pos_type: string | null;
  confidence: number | null; battery: number | null;
}

export interface Device {
  imei: string; label: string; name: string; allowed: boolean; allowed_source: string | null;
  first_seen_at: number | null;
  jimi: { name: string | null; seen_at: number | null; online: boolean | null; battery: number | null; expired: boolean };
  wialon: {
    link: Link; checked_at: number | null; linked_at: number | null; detail: string | null;
    connection: "ok" | "network_error" | "idle"; last_error: string | null;
  };
  communication: { state: Comm; last_received_at: number | null; last_sent_at: number | null };
  counts: { received_24h: number; sent_24h: number; pending: number; sent: number; rejected: number; expired: number };
  position: Position | null;
}

export interface Overview {
  now: number; started_at: string | null; mode: string; polling_active: boolean; jimi_api: boolean;
  webhook_live_since: string | null;
  webhook: { requests: number; accepted: number; duplicates: number; invalid: number; last_at: string | null };
  last_push_at: string | number | null; last_poll_ok_at: string | null; last_poll_error: string | null;
  last_reconcile_at: string | null; last_link_check_at: string | null;
  reconcile_interval: number; link_check_interval: number;
  keep_sent_days: number; max_pending_days: number; event_days: number;
  liveness_problem: string | null; wialon_ips: string; webhook_path: string;
  totals: {
    tags: number; linked: number; not_linked: number; unknown: number; active: number; silent: number;
    in_jimi: number; received_24h: number; sent_24h: number; pending: number; blocked_pending: number;
    not_allowed: number; errors_24h: number; warnings_24h: number;
  };
  devices: Device[];
}

export type EventKind = "webhook" | "poll" | "wialon" | "system" | "admin" | "access";
export interface BridgeEvent {
  id: number; ts: number; last_ts: number; repeats: number; kind: EventKind;
  level: "info" | "warning" | "error"; imei: string | null; message: string;
  data: Record<string, unknown> | null;
}

export interface WialonUnit { id: number; name: string; last_message_at: number | null; lat: number | null; lon: number | null }

/** one stored position in a Tag's history */
export interface HistoryPoint extends Position {
  id: number;
  rx: number | null;        // when the bridge received it
  sent_at: number | null;   // when Wialon accepted it
}

export interface Summary { avg: number; median: number; p90: number; max: number; n: number }

export interface HistoryStats {
  count: number;
  first_t: number | null;
  last_t: number | null;
  interval: Summary | null;
  longest_gaps: Array<{ seconds: number; from: number; to: number }>;
  silent_at_end: number;
  distribution: Array<{ label: string; count: number }>;
  by_hour: number[];
  by_day: Array<{ day: number; count: number }>;
  distance_m: number;
  jimi_delay: Summary | null;
  wialon_delay: Summary | null;
  types: Record<string, number>;
  statuses: Record<string, number>;
}

export interface History {
  imei: string;
  start: number;
  end: number;
  total: number;
  truncated: boolean;
  available_types: Record<string, number>;
  stats: HistoryStats;
  points: HistoryPoint[];
}
