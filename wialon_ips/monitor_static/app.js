/* Tag Bridge monitor — single-page dashboard over /monitor/api */
"use strict";

const REFRESH_MS = 15000;
const SLOW_REFRESH_MS = 60000;
const SILENT_AFTER_S = 24 * 3600;
const KEY = "monitor.apiKey";

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmtN = (n) => (n ?? 0).toLocaleString();
// SVG attributes set by Leaflet cannot use var(): resolve theme colours to real values
const cssColor = (v) => {
  const m = /^var\((--[\w-]+)\)$/.exec(v);
  return m ? getComputedStyle(document.documentElement).getPropertyValue(m[1]).trim() : v;
};

const state = {
  key: localStorage.getItem(KEY) || sessionStorage.getItem(KEY) || "",
  overview: null,
  devices: new Map(),
  selected: null,
  trackHours: 24,
  tpHours: 24,
  events: [], hasMore: false,
  filter: { kind: "", levels: "", q: "", imei: null },
  units: null,
  firstFit: true,
  timer: null, slowTimer: null,
};

/* ---------------- icons ---------------- */
const I = {
  check: '<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
  x: '<svg viewBox="0 0 24 24"><path d="M7 7l10 10M17 7L7 17"/></svg>',
  alert: '<svg viewBox="0 0 24 24"><path d="M12 8v5M12 16.5v.5"/><path d="M10.3 3.9L2.4 18a2 2 0 0 0 1.7 3h15.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/></svg>',
  clock: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
  ban: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M5.6 5.6l12.8 12.8"/></svg>',
  inbox: '<svg viewBox="0 0 24 24"><path d="M12 3v10m0 0l-4-4m4 4l4-4"/><path d="M3 14h5l1.5 3h5L16 14h5v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>',
  poll: '<svg viewBox="0 0 24 24"><path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7"/></svg>',
  send: '<svg viewBox="0 0 24 24"><path d="M21 3L10 14"/><path d="M21 3l-7 18-4-7-7-4z"/></svg>',
  power: '<svg viewBox="0 0 24 24"><path d="M12 3v8"/><path d="M6.3 7.3a8 8 0 1 0 11.4 0"/></svg>',
  user: '<svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/></svg>',
  tag: '<svg viewBox="0 0 24 24"><path d="M20.6 13.4l-7.2 7.2a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8z"/><circle cx="7.5" cy="7.5" r="1.5"/></svg>',
  down: '<svg viewBox="0 0 24 24"><path d="M12 4v14m0 0l-5-5m5 5l5-5"/></svg>',
  up: '<svg viewBox="0 0 24 24"><path d="M12 20V6m0 0l-5 5m5-5l5 5"/></svg>',
  queue: '<svg viewBox="0 0 24 24"><path d="M4 6h16M4 12h16M4 18h10"/></svg>',
  pulse: '<svg viewBox="0 0 24 24"><path d="M3 12h4l3-8 4 16 3-8h4"/></svg>',
  sun: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>',
  moon: '<svg viewBox="0 0 24 24"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>',
};

const UNIT = {
  ok:            { cls: "good",    color: "var(--good)",    label: "Delivering",         icon: I.check },
  not_in_wialon: { cls: "crit",    color: "var(--crit)",    label: "No Wialon unit",     icon: I.x },
  network_error: { cls: "serious", color: "var(--serious)", label: "Wialon unreachable", icon: I.alert },
  waiting:       { cls: "neutral", color: "var(--neutral)", label: "Waiting",            icon: I.clock },
  not_allowed:   { cls: "neutral", color: "#7d848c",        label: "Not allowed",        icon: I.ban },
};
const KIND = {
  webhook: { label: "Jimi push", icon: I.inbox },
  poll:    { label: "Jimi polling", icon: I.poll },
  wialon:  { label: "Wialon", icon: I.send },
  system:  { label: "System", icon: I.power },
  admin:   { label: "Admin", icon: I.user },
};
const POINT_STATUS = {
  sent:     { color: "var(--good)",    label: "Delivered" },
  pending:  { color: "var(--warn)",    label: "Waiting" },
  rejected: { color: "var(--crit)",    label: "Refused by Wialon" },
  expired:  { color: "var(--neutral)", label: "Expired" },
};

/* ---------------- time helpers ---------------- */
const toMs = (v) => v == null ? null : typeof v === "number" ? v * 1000 : Date.parse(v);
function ago(v, now = Date.now()) {
  const ms = toMs(v);
  if (ms == null || isNaN(ms)) return "never";
  const s = Math.max(0, (now - ms) / 1000);
  if (s < 45) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}
function duration(sec) {
  sec = Math.max(0, Math.round(sec));
  const d = Math.floor(sec / 86400), h = Math.floor(sec % 86400 / 3600), m = Math.floor(sec % 3600 / 60);
  if (d) return `${d} d ${h} h`;
  if (h) return `${h} h ${m} min`;
  return `${m} min`;
}
const fmtTime = (v) => new Date(toMs(v)).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const fmtDateTime = (v) => toMs(v) == null ? "—" : new Date(toMs(v)).toLocaleString([], {
  day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
function dayLabel(ms) {
  const d = new Date(ms), t = new Date();
  const y = new Date(); y.setDate(t.getDate() - 1);
  if (d.toDateString() === t.toDateString()) return "Today";
  if (d.toDateString() === y.toDateString()) return "Yesterday";
  return d.toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" });
}

/* ---------------- device helpers ---------------- */
const displayName = (d) => d?.label || d?.name || (d ? `Tag ${d.imei.slice(-6)}` : "");
const isSilent = (d) => !d.last_received_at || (Date.now() / 1000 - d.last_received_at) > SILENT_AFTER_S;
const needsAttention = (d) => d.allowed && (d.unit === "not_in_wialon" || d.unit === "network_error" || isSilent(d));
const pill = (u) => `<span class="pill ${UNIT[u].cls}">${UNIT[u].icon}${UNIT[u].label}</span>`;
function imeiHtml(imei) {
  return `${esc(imei.slice(0, -6))}<b>${esc(imei.slice(-6))}</b>`;
}

/* ---------------- API ---------------- */
async function api(path, opts = {}) {
  const headers = { "X-API-Key": state.key, ...(opts.body ? { "Content-Type": "application/json" } : {}) };
  const r = await fetch(path, { ...opts, headers });
  if (r.status === 401) {
    showLogin("That API key was refused.");
    throw new Error("unauthorized");
  }
  if (!r.ok) {
    let detail = "";
    try { detail = (await r.json()).detail; } catch (_) { /* not JSON */ }
    throw new Error(typeof detail === "string" && detail ? detail : `HTTP ${r.status}`);
  }
  return r.json();
}

function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => { t.hidden = true; }, 3200);
}

/* ---------------- login ---------------- */
function showLogin(error = "") {
  clearInterval(state.timer); clearInterval(state.slowTimer);
  $("#app").hidden = true;
  $("#login").hidden = false;
  $("#login-error").textContent = error;
  $("#login-key").focus();
}

$("#login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  state.key = $("#login-key").value.trim();
  try {
    const r = await fetch("/monitor/api/overview", { headers: { "X-API-Key": state.key } });
    if (r.status === 401) { $("#login-error").textContent = "That API key was refused."; return; }
    if (!r.ok) { $("#login-error").textContent = `The bridge answered HTTP ${r.status}.`; return; }
  } catch (_) {
    $("#login-error").textContent = "Could not reach the bridge."; return;
  }
  ($("#login-remember").checked ? localStorage : sessionStorage).setItem(KEY, state.key);
  $("#login-key").value = "";
  start();
});

$("#logout").addEventListener("click", () => {
  localStorage.removeItem(KEY); sessionStorage.removeItem(KEY);
  state.key = "";
  showLogin();
});

/* ---------------- theme ---------------- */
function currentTheme() {
  return document.documentElement.dataset.theme ||
    (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
}
function paintThemeButton() {
  $("#theme").innerHTML = currentTheme() === "dark" ? I.sun : I.moon;
}
$("#theme").addEventListener("click", () => {
  const next = currentTheme() === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = next;
  localStorage.setItem("monitor.theme", next);
  paintThemeButton();
  renderThroughput();
});

/* ---------------- map ---------------- */
let map, tagLayer, trackLayer, unitLayer;
const markers = new Map();

function initMap() {
  map = L.map("map", { zoomControl: true, worldCopyJump: true }).setView([4.05, 9.7], 12);
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  }).addTo(map);
  tagLayer = L.layerGroup().addTo(map);
  trackLayer = L.layerGroup().addTo(map);
  unitLayer = L.layerGroup();
  L.control.layers(null, { "Tags": tagLayer, "Wialon units": unitLayer }, { collapsed: true }).addTo(map);
  map.on("overlayadd", (e) => { if (e.layer === unitLayer) loadUnits(); });
  L.control.scale({ imperial: false }).addTo(map);
}

function pinIcon(d, stacked = 0) {
  const sel = state.selected === d.imei ? " sel" : "";
  const stale = state.selected && !sel ? " dim" : isSilent(d) ? " stale" : "";
  const size = sel ? 24 : 18;
  const badge = stacked > 1 ? `<span class="pin-count" title="${stacked} Tags at this spot">${stacked}</span>` : "";
  return L.divIcon({
    className: "",
    html: `<div class="tag-pin${sel}${stale}" style="background:${UNIT[d.unit].color}">${badge}</div>`,
    iconSize: [size, size], iconAnchor: [size / 2, size / 2],
  });
}

function renderMarkers() {
  const seen = new Set();
  const bounds = [];
  // Tags within ~30 m of each other (e.g. stored at the office) share one spot: the
  // last one drawn carries a count and its tooltip lists them all
  const spots = new Map();
  const placed = [...state.devices.values()].filter((d) => d.position && d.position.lat != null);
  for (const d of placed) {
    const key = `${Math.round(d.position.lat / 0.0003)}:${Math.round(d.position.lon / 0.0003)}`;
    if (!spots.has(key)) spots.set(key, []);
    spots.get(key).push(d);
  }
  for (const group of spots.values()) {
    group.forEach((d, i) => {
      const p = d.position;
      const top = i === group.length - 1;
      seen.add(d.imei);
      bounds.push([p.lat, p.lon]);
      const tip = top && group.length > 1
        ? `<b>${group.length} Tags here</b><br>` + group.map((g) => `${esc(displayName(g))} · ${UNIT[g.unit].label}`).join("<br>")
        : `<b>${esc(displayName(d))}</b><br>${UNIT[d.unit].label} · ${esc(ago(p.t))}`;
      const icon = pinIcon(d, top ? group.length : 0);
      let m = markers.get(d.imei);
      if (!m) {
        m = L.marker([p.lat, p.lon], { icon, riseOnHover: true }).addTo(tagLayer);
        m.on("click", () => selectTag(d.imei));
        markers.set(d.imei, m);
      } else {
        m.setLatLng([p.lat, p.lon]);
        m.setIcon(icon);
      }
      m.setZIndexOffset(state.selected === d.imei ? 1000 : top ? 500 : 0);
      m.bindTooltip(tip, { direction: "top", offset: [0, -10] });
    });
  }
  for (const [imei, m] of markers) {
    if (!seen.has(imei)) { tagLayer.removeLayer(m); markers.delete(imei); }
  }
  if (state.firstFit && bounds.length) {
    map.fitBounds(bounds, { padding: [40, 40], maxZoom: 15 });
    state.firstFit = false;
  }
}

function renderMapLegend() {
  const el = $("#map-legend");
  if (state.selected) {
    el.innerHTML = Object.values(POINT_STATUS).map((s) =>
      `<span><i class="dot" style="background:${s.color}"></i>${s.label}</span>`).join("") +
      `<span><i class="dot" style="background:var(--accent);border-radius:2px;height:3px;width:16px"></i>Path</span>`;
  } else {
    el.innerHTML = ["ok", "not_in_wialon", "network_error", "waiting", "not_allowed"].map((u) =>
      `<span><i class="dot" style="background:${UNIT[u].color}"></i>${UNIT[u].label}</span>`).join("") +
      `<span><i class="dot" style="background:var(--neutral);opacity:.55"></i>Silent for 24 h+</span>`;
  }
}

async function loadTrack(fit) {
  const imei = state.selected;
  if (!imei) return;
  const { points } = await api(`/monitor/api/tags/${encodeURIComponent(imei)}/track?hours=${state.trackHours}`);
  if (state.selected !== imei) return;
  trackLayer.clearLayers();
  const d = state.devices.get(imei);
  const range = { 6: "6 hours", 24: "24 hours", 168: "7 days", 720: "30 days" }[state.trackHours];
  $("#map-title").textContent = `Track · ${displayName(d)}`;
  $("#map-sub").textContent = points.length
    ? `${fmtN(points.length)} stored point${points.length === 1 ? "" : "s"} in the last ${range}`
    : `No stored points in the last ${range}`;
  const latlngs = points.filter((p) => p.lat != null).map((p) => [p.lat, p.lon]);
  if (latlngs.length > 1) {
    L.polyline(latlngs, { color: cssColor("var(--accent)"), weight: 3, opacity: .75, lineJoin: "round" }).addTo(trackLayer);
  }
  points.forEach((p, i) => {
    if (p.lat == null) return;
    const s = POINT_STATUS[p.status] || POINT_STATUS.pending;
    const last = i === points.length - 1;
    L.circleMarker([p.lat, p.lon], {
      radius: last ? 7 : 4.5, color: "#fff", weight: last ? 3 : 1.5, fillColor: cssColor(s.color), fillOpacity: 1,
    }).bindTooltip(
      `<b>${esc(fmtDateTime(p.t))}</b><br>${s.label}` +
      (p.pos_type ? ` · ${esc(p.pos_type)}` : "") +
      (p.speed != null ? ` · ${esc(p.speed)} km/h` : "") +
      (p.confidence != null ? ` · accuracy ${esc(p.confidence)}` : ""), { direction: "top" },
    ).addTo(trackLayer);
  });
  if (fit) {
    if (latlngs.length > 1) map.fitBounds(latlngs, { padding: [50, 50], maxZoom: 17 });
    else if (d?.position) map.setView([d.position.lat, d.position.lon], 16);
  }
}

/* ---------------- KPIs & header ---------------- */
function kpi({ icon, label, value, foot, tone = "", bar = "" }) {
  return `<div class="kpi ${tone}"><div class="kpi-label">${icon}${label}</div>
    <div class="kpi-value">${value}</div>${bar}<div class="kpi-foot">${foot}</div></div>`;
}

function renderHeader(o) {
  const t = o.totals;
  const pushAge = o.last_push_at ? (Date.now() - toMs(o.last_push_at)) / 1000 : null;
  const lastData = Math.max(0, ...o.devices.map((d) => d.last_received_at || 0));
  const silentFor = lastData ? Date.now() / 1000 - lastData : null;

  // health verdict
  let tone = "good", text = "All systems normal", icon = I.check;
  if (o.polling_active && o.last_poll_error) {
    tone = "crit"; icon = I.alert; text = "Jimi API polling is failing";
  } else if (!o.polling_active && silentFor != null && silentFor > 6 * 3600) {
    tone = "crit"; icon = I.alert; text = `No data from Jimi for ${duration(silentFor)}`;
  } else if (t.no_unit || o.devices.some((d) => d.allowed && d.unit === "network_error")) {
    tone = "warn"; icon = I.alert;
    const n = o.devices.filter((d) => d.allowed && (d.unit === "not_in_wialon" || d.unit === "network_error")).length;
    text = `Running · ${n} Tag${n === 1 ? "" : "s"} not reaching Wialon`;
  } else if (t.errors_24h) {
    tone = "warn"; icon = I.alert; text = `Running · ${t.errors_24h} error${t.errors_24h === 1 ? "" : "s"} in 24 h`;
  }
  const h = $("#health");
  h.className = `health ${tone}`;
  h.innerHTML = `${icon}<span>${esc(text)}</span>`;

  const up = o.started_at ? duration((Date.now() - toMs(o.started_at)) / 1000) : "—";
  $("#topbar-meta").innerHTML =
    `<span>Mode <b>${esc(o.mode)}</b></span>` +
    `<span>Jimi polling <b>${o.polling_active ? "on" : "off"}</b></span>` +
    `<span>Up <b>${esc(up)}</b></span>`;

  const ours = o.devices.filter((d) => d.allowed);
  const seg = (n, color) => n ? `<span style="flex:${n};background:${color}"></span>` : "";
  const other = Math.max(0, t.tags - t.delivering - t.no_unit);
  const bar = `<div class="kpi-bar" role="img" aria-label="${t.delivering} delivering, ${t.no_unit} without Wialon unit, ${other} other">
    ${seg(t.delivering, "var(--good)")}${seg(t.no_unit, "var(--crit)")}${seg(other, "var(--neutral)")}</div>`;
  const delivPct = t.received_24h ? Math.round(100 * t.sent_24h / t.received_24h) : null;
  const blocked = ours.filter((d) => d.pending && (d.unit === "not_in_wialon" || d.unit === "network_error")).length;

  $("#kpis").innerHTML = [
    kpi({ icon: I.tag, label: "Tags reporting · 24 h",
      value: `${t.communicating_24h}<small> / ${t.tags}</small>`, bar,
      foot: `${t.delivering} delivering<span class="sep">·</span>${t.no_unit} without Wialon unit`,
      tone: t.no_unit ? "attn" : "" }),
    kpi({ icon: I.down, label: "Points received · 24 h", value: fmtN(t.received_24h),
      foot: `${fmtN(o.webhook.requests)} Jimi push${o.webhook.requests === 1 ? "" : "es"} since start` }),
    kpi({ icon: I.up, label: "Delivered to Wialon · 24 h", value: fmtN(t.sent_24h),
      foot: delivPct == null ? "Nothing received yet" : `${delivPct}% of points received` }),
    kpi({ icon: I.queue, label: "Waiting to send", value: fmtN(t.pending),
      foot: blocked ? `${blocked} Tag${blocked === 1 ? "" : "s"} blocked · expire after ${o.max_pending_days} d` : "Queue is clear",
      tone: blocked ? "alert" : "" }),
    kpi({ icon: I.inbox, label: "Last Jimi push", value: o.last_push_at ? esc(ago(o.last_push_at)) : "—",
      foot: o.last_push_at ? esc(fmtDateTime(o.last_push_at)) : "No push recorded yet",
      tone: pushAge != null && pushAge > 6 * 3600 ? "alert" : "" }),
    kpi({ icon: I.pulse, label: "Problems · 24 h", value: `${fmtN(t.errors_24h)}<small> errors</small>`,
      foot: `${fmtN(t.warnings_24h)} warning${t.warnings_24h === 1 ? "" : "s"}`,
      tone: t.errors_24h ? "alert" : "" }),
  ].join("");

  // service facts
  const fact = (k, v) => `<dt>${k}</dt><dd>${v}</dd>`;
  $("#facts").innerHTML = [
    fact("Mode", `<b>${esc(o.mode)}</b>`),
    fact("Jimi API polling", o.polling_active ? "On" : `Off${o.webhook_live_since ? ` · webhook live since ${esc(fmtDateTime(o.webhook_live_since))}` : ""}`),
    o.polling_active ? fact("Last poll", `${esc(ago(o.last_poll_ok_at))}${o.last_poll_error ? ` · <span style="color:var(--crit-ink)">${esc(o.last_poll_error)}</span>` : ""}`) : "",
    fact("Webhook path", `<code>${esc(o.webhook_path)}</code>`),
    fact("Pushes since start", `${fmtN(o.webhook.requests)} · ${fmtN(o.webhook.accepted)} new · ${fmtN(o.webhook.duplicates)} dup · ${fmtN(o.webhook.invalid)} invalid`),
    fact("Wialon IPS server", `<code>${esc(o.wialon_ips)}</code>`),
    fact("Bridge started", esc(fmtDateTime(o.started_at))),
    fact("History kept", `${o.keep_sent_days} d delivered · ${o.max_pending_days} d undelivered · ${o.event_days} d activity`),
  ].join("");

  const acts = [];
  if (o.polling_active) acts.push(`<button class="btn" data-act="poll">Poll Jimi now</button>`);
  if (o.mode === "hybrid" && !o.polling_active) acts.push(`<button class="btn" data-act="resume">Resume Jimi polling</button>`);
  $("#service-actions").innerHTML = acts.join("");
}

$("#service-actions").addEventListener("click", async (e) => {
  const act = e.target.closest("button")?.dataset.act;
  if (!act) return;
  try {
    if (act === "poll") { await api("/bridge/poll", { method: "POST" }); toast("Poll started"); }
    if (act === "resume") {
      if (!confirm("Switch Jimi API polling back on? Use this if Jimi stopped pushing to the webhook.")) return;
      await api("/bridge/polling/resume", { method: "POST" }); toast("Polling resumed");
    }
    refresh();
  } catch (err) { toast(err.message); }
});

/* ---------------- tag list ---------------- */
function renderTags() {
  const q = $("#tag-search").value.trim().toLowerCase();
  const f = $("#tag-filter").value;
  const now = Date.now() / 1000;
  let list = [...state.devices.values()];
  list = list.filter((d) => {
    if (q && !(`${displayName(d)} ${d.imei}`.toLowerCase().includes(q))) return false;
    if (f === "ours") return d.allowed;
    if (f === "problems") return needsAttention(d);
    if (f === "active") return d.last_received_at && now - d.last_received_at < SILENT_AFTER_S;
    return true;
  });
  list.sort((a, b) => (b.allowed - a.allowed) || ((b.last_received_at || 0) - (a.last_received_at || 0)));
  $("#tags-count").textContent = state.devices.size;
  $("#tag-list").innerHTML = list.length ? list.map((d) => {
    const silent = isSilent(d);
    const counts = [
      d.received_24h || d.sent_24h ? `${fmtN(d.received_24h)} in · ${fmtN(d.sent_24h)} out · 24 h` : "",
      d.pending ? `<span style="color:var(--warn-ink)">${fmtN(d.pending)} waiting</span>` : "",
    ].filter(Boolean).join(" · ");
    return `<li class="tag-row${state.selected === d.imei ? " sel" : ""}" data-imei="${esc(d.imei)}" tabindex="0">
      <i class="dot" style="background:${UNIT[d.unit].color}"></i>
      <div class="tag-main"><div class="tag-name">${esc(displayName(d))}</div>
        <div class="tag-imei">${imeiHtml(d.imei)}</div>
        ${counts ? `<div class="tag-meta">${counts}</div>` : ""}</div>
      <div class="tag-right">${pill(d.unit)}
        <span class="tag-when${silent && d.allowed ? " silent" : ""}">${d.last_received_at ? esc(ago(d.last_received_at)) : "no data"}</span></div>
    </li>`;
  }).join("") : `<li class="empty">No Tags match.</li>`;
}

$("#tag-list").addEventListener("click", (e) => {
  const row = e.target.closest(".tag-row");
  if (row) selectTag(row.dataset.imei);
});
$("#tag-list").addEventListener("keydown", (e) => {
  const row = e.target.closest(".tag-row");
  if (row && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); selectTag(row.dataset.imei); }
});
$("#tag-search").addEventListener("input", renderTags);
$("#tag-filter").addEventListener("change", renderTags);

/* ---------------- Wialon units ---------------- */
async function loadUnits() {
  try {
    state.units = await api("/monitor/api/wialon/units");
  } catch (e) {
    state.units = { units: [], error: e.message };
  }
  renderUnits();
}

function renderUnits() {
  const u = state.units;
  if (!u) return;
  const list = [...u.units].sort((a, b) => (b.last_message_at || 0) - (a.last_message_at || 0));
  $("#units-count").textContent = list.length;
  $("#units-note").textContent = u.error
    ? `Could not read Wialon units: ${u.error}`
    : "Units visible to the bridge's Wialon token, newest message first.";
  $("#unit-list").innerHTML = list.map((x) => {
    const stale = !x.last_message_at || Date.now() / 1000 - x.last_message_at > SILENT_AFTER_S;
    return `<li class="unit-row"><div class="unit-name">${esc(x.name)}</div>
      <div class="unit-when"${stale ? ' style="color:var(--warn-ink)"' : ""}>${x.last_message_at ? esc(ago(x.last_message_at)) : "never"}</div>
      <div class="unit-id">unit ${esc(x.id)}${x.last_message_at ? ` · ${esc(fmtDateTime(x.last_message_at))}` : ""}</div></li>`;
  }).join("") || `<li class="empty">No units.</li>`;

  unitLayer.clearLayers();
  for (const x of list) {
    if (x.lat == null) continue;
    L.marker([x.lat, x.lon], {
      icon: L.divIcon({ className: "", iconSize: [14, 14], iconAnchor: [7, 7],
        html: '<div style="width:14px;height:14px;border-radius:3px;border:2.5px solid var(--accent);background:var(--surface)"></div>' }),
    }).bindTooltip(`<b>${esc(x.name)}</b><br>Wialon · ${esc(ago(x.last_message_at))}`, { direction: "top" }).addTo(unitLayer);
  }
}

$$(".tab").forEach((t) => t.addEventListener("click", () => {
  $$(".tab").forEach((x) => { x.classList.toggle("on", x === t); x.setAttribute("aria-selected", x === t); });
  $("#panel-tags").hidden = t.dataset.tab !== "tags";
  $("#panel-units").hidden = t.dataset.tab !== "units";
  if (t.dataset.tab === "units" && !state.units) loadUnits();
}));

/* ---------------- activity timeline ---------------- */
function eventQuery(extra = {}) {
  const p = new URLSearchParams();
  const f = state.filter;
  if (f.kind) p.append("kind", f.kind);
  if (f.levels) f.levels.split(",").forEach((l) => p.append("level", l));
  if (f.q) p.set("q", f.q);
  if (f.imei) p.set("imei", f.imei);
  for (const [k, v] of Object.entries(extra)) p.set(k, v);
  return p.toString();
}

function dataRows(data) {
  if (!data || typeof data !== "object") return "";
  const rows = Object.entries(data).filter(([, v]) => v != null && !(Array.isArray(v) && !v.length)
    && !(typeof v === "object" && !Array.isArray(v) && !Object.keys(v).length));
  if (!rows.length) return "";
  const val = (k, v) => {
    if (k === "tags" && typeof v === "object") {
      return Object.entries(v).map(([imei, n]) => `${displayName(state.devices.get(imei) || { imei })} (${imei}): ${n}`).join("\n");
    }
    if (typeof v === "object") return JSON.stringify(v, null, 1);
    if (/^\d{4}-\d\d-\d\dT/.test(String(v))) return `${fmtDateTime(v)}  (${v})`;
    return String(v);
  };
  const label = { from: "Sender", tags: "Points per Tag", errors: "Problems", first: "Oldest point",
    last: "Newest point", answer: "Wialon answer", pending: "Points waiting", body: "Body",
    content_type: "Content type", down_since: "Down since", seconds: "Seconds", source: "Source",
    gps_time: "Point time", error: "Error" };
  return rows.map(([k, v]) => `<dt>${esc(label[k] || k)}</dt><dd>${esc(val(k, v))}</dd>`).join("");
}

function eventHtml(ev, { fresh = false, compact = false } = {}) {
  const k = KIND[ev.kind] || KIND.system;
  const dev = ev.imei ? state.devices.get(ev.imei) : null;
  const details = dataRows(ev.data);
  const levelLabel = ev.level === "error" ? "Error" : ev.level === "warning" ? "Warning" : "";
  const meta = [
    `<span>${k.label}</span>`,
    levelLabel ? `<span style="color:var(--${ev.level === "error" ? "crit" : "warn"}-ink);font-weight:600">${levelLabel}</span>` : "",
    ev.imei && !compact ? `<button class="ev-tag" data-imei="${esc(ev.imei)}">${esc(dev ? displayName(dev) : ev.imei)}</button>` : "",
    ev.repeats > 1 ? `<span class="ev-rep" title="First at ${esc(fmtDateTime(ev.ts))}">×${fmtN(ev.repeats)} since ${esc(fmtTime(ev.ts))}</span>` : "",
    details ? `<button class="ev-more" data-id="${ev.id}" aria-expanded="false">Details</button>` : "",
  ].filter(Boolean).join("");
  return `<li class="ev k-${esc(ev.kind)} l-${esc(ev.level)}${fresh ? " fresh" : ""}" data-id="${ev.id}">
    <div class="ev-icon" aria-hidden="true">${ev.level === "info" ? k.icon : I.alert}</div>
    <div class="ev-body"><div class="ev-msg">${esc(ev.message)}</div><div class="ev-meta">${meta}</div></div>
    <div class="ev-time" title="${esc(new Date(toMs(ev.last_ts)).toLocaleString())}">${esc(fmtTime(ev.last_ts))}<small>${esc(ago(ev.last_ts))}</small></div>
    ${details ? `<dl class="ev-data" hidden>${details}</dl>` : ""}
  </li>`;
}

function renderTimeline(freshIds = new Set()) {
  let html = "", day = null;
  for (const ev of state.events) {
    const d = dayLabel(toMs(ev.last_ts));
    if (d !== day) { html += `<li class="ev-day">${esc(d)}</li>`; day = d; }
    html += eventHtml(ev, { fresh: freshIds.has(ev.id) });
  }
  const open = new Set($$("#timeline .ev-data:not([hidden])").map((x) => x.closest(".ev").dataset.id));
  $("#timeline").innerHTML = html || `<li class="empty">No activity matches.</li>`;
  open.forEach((id) => {
    const li = $(`#timeline .ev[data-id="${CSS.escape(id)}"]`);
    if (li) { $(".ev-data", li).hidden = false; $(".ev-more", li).setAttribute("aria-expanded", "true"); }
  });
  $("#more-events").hidden = !state.hasMore;
  $("#events-end").hidden = state.hasMore || !state.events.length;
  const tf = $("#event-tag-filter");
  if (state.filter.imei) {
    const dev = state.devices.get(state.filter.imei);
    tf.hidden = false;
    tf.innerHTML = `<span>Showing activity of <b>${esc(dev ? displayName(dev) : state.filter.imei)}</b></span><button id="clear-tag-filter">Show all Tags</button>`;
  } else tf.hidden = true;
}

async function loadEvents({ reset = false, older = false } = {}) {
  if (older && state.events.length) {
    const last = state.events[state.events.length - 1];
    const r = await api(`/monitor/api/events?${eventQuery({ limit: 100, before_ts: last.last_ts, before_id: last.id })}`);
    state.events.push(...r.events);
    state.hasMore = r.has_more;
    renderTimeline();
    return;
  }
  const r = await api(`/monitor/api/events?${eventQuery({ limit: 60 })}`);
  let fresh = new Set();
  if (reset || !state.events.length) {
    state.events = r.events;
    state.hasMore = r.has_more;
  } else {
    const known = new Map(state.events.map((e) => [e.id, e.last_ts]));
    fresh = new Set(r.events.filter((e) => known.get(e.id) !== e.last_ts).map((e) => e.id));
    const ids = new Set(r.events.map((e) => e.id));
    const oldest = r.events.length ? r.events[r.events.length - 1].last_ts : Infinity;
    const rest = state.events.filter((e) => !ids.has(e.id) && e.last_ts < oldest);
    state.events = [...r.events, ...rest];
    if (!rest.length) state.hasMore = r.has_more;
  }
  renderTimeline(fresh);
}

$("#timeline").addEventListener("click", (e) => {
  const more = e.target.closest(".ev-more");
  if (more) {
    const dl = $(".ev-data", more.closest(".ev"));
    dl.hidden = !dl.hidden;
    more.setAttribute("aria-expanded", String(!dl.hidden));
    more.textContent = dl.hidden ? "Details" : "Hide details";
    return;
  }
  const tag = e.target.closest(".ev-tag");
  if (tag) selectTag(tag.dataset.imei);
});
$("#event-tag-filter").addEventListener("click", (e) => {
  if (e.target.id === "clear-tag-filter") { state.filter.imei = null; loadEvents({ reset: true }); }
});
$("#kind-chips").addEventListener("click", (e) => {
  const c = e.target.closest(".chip");
  if (!c) return;
  $$(".chip", $("#kind-chips")).forEach((x) => x.classList.toggle("on", x === c));
  state.filter.kind = c.dataset.kind;
  loadEvents({ reset: true });
});
$("#level-filter").addEventListener("change", (e) => { state.filter.levels = e.target.value; loadEvents({ reset: true }); });
let searchT;
$("#event-search").addEventListener("input", (e) => {
  clearTimeout(searchT);
  searchT = setTimeout(() => { state.filter.q = e.target.value.trim(); loadEvents({ reset: true }); }, 300);
});
$("#more-events").addEventListener("click", () => loadEvents({ older: true }));

/* ---------------- throughput chart ---------------- */
let tpData = null;
async function loadThroughput() {
  tpData = await api(`/monitor/api/throughput?hours=${state.tpHours}`);
  renderThroughput();
}

// round tick step (1, 2, 5 × 10^n) giving about four intervals
function niceStep(v) {
  const raw = Math.max(1, v / 4);
  const p = Math.pow(10, Math.floor(Math.log10(raw)));
  for (const m of [1, 2, 5, 10]) if (m * p >= raw) return m * p;
  return 10 * p;
}

function bucketLabel(t, bucket, long = false) {
  const d = new Date(t * 1000);
  if (bucket < 86400 && state.tpHours <= 48) {
    const end = new Date((t + bucket) * 1000);
    return long ? `${d.toLocaleDateString([], { day: "numeric", month: "short" })}, ${fmtTime(t)}–${fmtTime(end / 1000)}` : fmtTime(t);
  }
  return long ? d.toLocaleString([], { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })
    : d.toLocaleDateString([], { day: "numeric", month: "short" });
}

function renderThroughput() {
  if (!tpData) return;
  const { series, bucket } = tpData;
  const el = $("#tp-chart");
  $("#tp-bucket").textContent = bucket === 3600 ? "hour" : `${bucket / 3600} hours`;
  const W = Math.max(280, el.clientWidth - 18), H = 200;
  const m = { l: 34, r: 6, t: 8, b: 22 };
  const iw = W - m.l - m.r, ih = H - m.t - m.b;
  const peak = Math.max(1, ...series.map((s) => Math.max(s.received, s.sent)));
  const step = niceStep(peak);
  const max = Math.ceil(peak / step) * step;
  const n = series.length;
  const gw = iw / n;
  const bw = Math.max(1.5, Math.min(10, (gw - 4) / 2));
  const y = (v) => m.t + ih - (v / max) * ih;
  const bar = (x, v, color) => {
    if (!v) return "";
    const top = y(v), h = m.t + ih - top, r = Math.min(2, bw / 2, h);
    return `<path d="M${x},${m.t + ih} V${top + r} Q${x},${top} ${x + r},${top} H${x + bw - r} Q${x + bw},${top} ${x + bw},${top + r} V${m.t + ih} Z" fill="${color}"/>`;
  };
  const ticks = Array.from({ length: max / step + 1 }, (_, i) => i * step);
  const every = Math.max(1, Math.ceil(n / Math.floor(iw / 64)));
  let svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Points received and delivered per ${esc($("#tp-bucket").textContent)}">`;
  svg += `<g class="grid">${ticks.map((t) => `<line x1="${m.l}" x2="${W - m.r}" y1="${y(t)}" y2="${y(t)}"/>`).join("")}</g>`;
  svg += `<g class="axis">${ticks.map((t) => `<text x="${m.l - 6}" y="${y(t) + 3.5}" text-anchor="end">${fmtN(Math.round(t))}</text>`).join("")}`;
  series.forEach((s, i) => {
    if (i % every === 0) svg += `<text x="${m.l + i * gw + gw / 2}" y="${H - 6}" text-anchor="middle">${esc(bucketLabel(s.t, bucket))}</text>`;
  });
  svg += `</g>`;
  series.forEach((s, i) => {
    const x0 = m.l + i * gw + (gw - (2 * bw + 2)) / 2;
    svg += bar(x0, s.received, "var(--s-received)") + bar(x0 + bw + 2, s.sent, "var(--s-sent)");
  });
  svg += `<line class="baseline" x1="${m.l}" x2="${W - m.r}" y1="${m.t + ih}" y2="${m.t + ih}"/>`;
  series.forEach((s, i) => {
    svg += `<rect class="hit" data-i="${i}" x="${m.l + i * gw}" y="${m.t}" width="${gw}" height="${ih}" rx="3"/>`;
  });
  svg += `</svg><div class="chart-tip" hidden></div>`;
  el.innerHTML = svg;

  const tot = series.reduce((a, s) => ({ r: a.r + s.received, s: a.s + s.sent }), { r: 0, s: 0 });
  $("#tp-legend").innerHTML =
    `<span><i style="background:var(--s-received)"></i>Received <b>${fmtN(tot.r)}</b></span>` +
    `<span><i style="background:var(--s-sent)"></i>Delivered <b>${fmtN(tot.s)}</b></span>`;
  $("#tp-table").innerHTML = `<div class="tbl-scroll"><table><thead><tr><th>Period</th><th>Received</th><th>Delivered</th></tr></thead><tbody>${
    [...series].reverse().map((s) => `<tr><td>${esc(bucketLabel(s.t, bucket, true))}</td><td>${fmtN(s.received)}</td><td>${fmtN(s.sent)}</td></tr>`).join("")
  }</tbody></table></div>`;

  const tip = $(".chart-tip", el);
  el.querySelectorAll(".hit").forEach((r) => {
    r.addEventListener("mouseenter", () => {
      const s = series[+r.dataset.i];
      tip.innerHTML = `<div class="t">${esc(bucketLabel(s.t, bucket, true))}</div>
        <div><span><i style="background:var(--s-received)"></i>Received</span><b>${fmtN(s.received)}</b></div>
        <div><span><i style="background:var(--s-sent)"></i>Delivered</span><b>${fmtN(s.sent)}</b></div>`;
      tip.hidden = false;
      const scale = el.clientWidth / W;
      const x = (+r.getAttribute("x") + gw / 2) * scale;
      tip.style.left = `${Math.min(Math.max(8, x - 80), el.clientWidth - 170)}px`;
      tip.style.top = "0px";
    });
    r.addEventListener("mouseleave", () => { tip.hidden = true; });
  });
}

function bindSeg(id, onPick) {
  $(id).addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    $$("button", $(id)).forEach((x) => x.classList.toggle("on", x === b));
    onPick(+b.dataset.h);
  });
}
bindSeg("#tp-range", (h) => { state.tpHours = h; loadThroughput(); });
bindSeg("#track-range", (h) => { state.trackHours = h; loadTrack(true); });
let resizeT;
window.addEventListener("resize", () => { clearTimeout(resizeT); resizeT = setTimeout(renderThroughput, 150); });

/* ---------------- tag drawer ---------------- */
function adviceFor(d) {
  if (!d.allowed) {
    return { tone: "warn", html: `<b>Not on the allowlist</b>Points from this IMEI are kept but never sent to Wialon. Add it below only if it is one of your Tags.` };
  }
  if (d.unit === "not_in_wialon") {
    return { tone: "", html: `<b>Wialon refuses this Tag</b>Wialon has no <i>Wialon IPS</i> unit with this unique ID, so ${fmtN(d.pending)} point${d.pending === 1 ? " is" : "s are"} waiting. In Wialon, open or create its unit and set:
      <ol><li>Device type: <b>Wialon IPS</b></li><li>Unique ID: <code>${esc(d.imei)}</code></li><li>Password: empty</li></ol>
      The bridge retries every 10 minutes and then sends the waiting points. Points expire after ${state.overview.max_pending_days} days.` };
  }
  if (d.unit === "network_error") {
    return { tone: "", html: `<b>Wialon unreachable</b>The Wialon IPS server could not be reached for this Tag. The bridge retries automatically; points are kept.` };
  }
  if (isSilent(d)) {
    return { tone: "warn", html: `<b>No data for ${d.last_received_at ? esc(duration(Date.now() / 1000 - d.last_received_at)) : "a long time"}</b>The Tag may be switched off, out of range of phones/gateways, or not linked to the Jimi account that pushes to this bridge.` };
  }
  return null;
}

function renderDrawer() {
  const d = state.devices.get(state.selected);
  if (!d) return;
  $("#d-imei").textContent = d.imei;
  $("#d-title").textContent = displayName(d);
  $("#d-status").innerHTML = pill(d.unit) + (isSilent(d) && d.allowed ? ` <span class="pill warn">${I.clock}Silent</span>` : "");
  const stat = (v, l) => `<div class="d-stat"><b>${v}</b><span>${l}</span></div>`;
  $("#d-stats").innerHTML = stat(fmtN(d.received_24h), "received · 24 h") + stat(fmtN(d.sent_24h), "delivered · 24 h")
    + stat(fmtN(d.pending), "waiting");
  const a = adviceFor(d);
  const adv = $("#d-advice");
  adv.className = `d-advice${a?.tone ? ` ${a.tone}` : ""}`;
  adv.innerHTML = a ? a.html : "";
  const p = d.position;
  const fact = (k, v) => `<dt>${k}</dt><dd>${v}</dd>`;
  $("#d-pos").innerHTML = p ? [
    fact("Time", `${esc(fmtDateTime(p.t))} · ${esc(ago(p.t))}`),
    fact("Coordinates", `<code>${p.lat.toFixed(5)}, ${p.lon.toFixed(5)}</code>`),
    p.pos_type ? fact("Source", esc(p.pos_type)) : "",
    p.confidence != null ? fact("Accuracy level", esc(p.confidence)) : "",
    p.speed != null ? fact("Speed", `${esc(p.speed)} km/h`) : "",
    p.battery != null ? fact("Battery", `${esc(p.battery)} %`) : "",
    fact("Delivery", esc((POINT_STATUS[p.status] || {}).label || p.status)),
    fact("Last received", esc(fmtDateTime(d.last_received_at))),
    fact("Last delivered", esc(fmtDateTime(d.last_sent_at))),
    d.rejected ? fact("Refused points", fmtN(d.rejected)) : "",
    d.expired ? fact("Expired points", fmtN(d.expired)) : "",
  ].join("") : `<dd class="muted" style="grid-column:1/-1;text-align:left">No stored position.</dd>`;
  if (document.activeElement !== $("#d-label")) $("#d-label").value = d.label || "";
  $("#d-allow").innerHTML = d.allowed
    ? `<div class="inline-form" style="align-items:center;justify-content:space-between"><span class="muted">On the allowlist${d.allowed_source ? ` (added by ${esc(d.allowed_source)})` : ""}</span><button class="btn btn-danger" data-allow="remove">Remove</button></div>`
    : `<div class="inline-form" style="align-items:center;justify-content:space-between"><span class="muted">Not sent to Wialon</span><button class="btn" data-allow="add">Add to allowlist</button></div>`;
}

async function loadDrawerEvents() {
  const imei = state.selected;
  if (!imei) return;
  const r = await api(`/monitor/api/events?imei=${encodeURIComponent(imei)}&limit=40`);
  if (state.selected !== imei) return;
  $("#d-events").innerHTML = r.events.map((e) => eventHtml(e, { compact: true })).join("") || `<li class="empty">No activity yet.</li>`;
}

$("#d-events").addEventListener("click", (e) => {
  const more = e.target.closest(".ev-more");
  if (!more) return;
  const dl = $(".ev-data", more.closest(".ev"));
  dl.hidden = !dl.hidden;
  more.textContent = dl.hidden ? "Details" : "Hide details";
});

function selectTag(imei) {
  if (!state.devices.has(imei)) return;
  state.selected = imei;
  $("#drawer").hidden = false;
  document.body.classList.add("drawer-open");
  setTimeout(() => { map.invalidateSize(); renderThroughput(); }, 50);
  $("#track-range").hidden = false;
  renderDrawer();
  renderTags();
  renderMarkers();
  renderMapLegend();
  loadTrack(true).catch((e) => toast(e.message));
  loadDrawerEvents().catch(() => {});
}

function closeDrawer() {
  state.selected = null;
  $("#drawer").hidden = true;
  document.body.classList.remove("drawer-open");
  setTimeout(() => { map.invalidateSize(); renderThroughput(); }, 50);
  $("#track-range").hidden = true;
  trackLayer.clearLayers();
  $("#map-title").textContent = "Live map";
  $("#map-sub").textContent = "Last known position of every Tag";
  renderTags();
  renderMarkers();
  renderMapLegend();
}
$("#d-close").addEventListener("click", closeDrawer);
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && state.selected) closeDrawer(); });

$("#d-label-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const imei = state.selected;
  try {
    await api(`/monitor/api/tags/${encodeURIComponent(imei)}/label`, {
      method: "PUT", body: JSON.stringify({ label: $("#d-label").value.trim() }) });
    toast("Name saved");
    $("#d-label").blur();
    await refresh();
    loadDrawerEvents();
  } catch (err) { toast(err.message); }
});

$("#d-allow").addEventListener("click", async (e) => {
  const act = e.target.closest("button")?.dataset.allow;
  if (!act) return;
  const imei = state.selected;
  const d = state.devices.get(imei);
  const msg = act === "add"
    ? `Send ${displayName(d)} (${imei}) to Wialon?\n\nOnly do this for your own Tags: Wialon logs devices in by unique ID across the whole hosting.`
    : `Stop sending ${displayName(d)} (${imei}) to Wialon? Its points will be kept but not delivered.`;
  if (!confirm(msg)) return;
  try {
    await api(`/bridge/allowed/${encodeURIComponent(imei)}`, { method: act === "add" ? "POST" : "DELETE" });
    toast(act === "add" ? "Added to the allowlist" : "Removed from the allowlist");
    await refresh();
    loadDrawerEvents();
  } catch (err) { toast(err.message); }
});

/* ---------------- refresh loop ---------------- */
let refreshing = false;
async function refresh() {
  if (refreshing) return;
  refreshing = true;
  $("#refresh").classList.add("spin");
  try {
    const o = await api("/monitor/api/overview");
    state.overview = o;
    state.devices = new Map(o.devices.map((d) => [d.imei, d]));
    renderHeader(o);
    renderTags();
    renderMarkers();
    if (state.selected) {
      renderDrawer();
      loadTrack(false).catch(() => {});
      loadDrawerEvents().catch(() => {});
    }
    await loadEvents();
    $("#live").classList.remove("stale");
    $("#live-text").textContent = "Live";
  } catch (e) {
    if (e.message !== "unauthorized") {
      $("#live").classList.add("stale");
      $("#live-text").textContent = "Offline";
    }
  } finally {
    refreshing = false;
    setTimeout(() => $("#refresh").classList.remove("spin"), 600);
  }
}
$("#refresh").addEventListener("click", () => { refresh(); loadThroughput().catch(() => {}); if (state.units) loadUnits(); });

async function slowRefresh() {
  loadThroughput().catch(() => {});
  if (state.units || map.hasLayer(unitLayer)) loadUnits();
}

function start() {
  $("#login").hidden = true;
  $("#app").hidden = false;
  const setTopbar = () => document.documentElement.style.setProperty("--topbar-h", `${$(".topbar").offsetHeight}px`);
  setTopbar();
  window.addEventListener("resize", setTopbar);
  if (!map) initMap();
  setTimeout(() => map.invalidateSize(), 0);
  paintThemeButton();
  renderMapLegend();
  refresh();
  slowRefresh();
  clearInterval(state.timer); clearInterval(state.slowTimer);
  state.timer = setInterval(() => { if (!document.hidden) refresh(); }, REFRESH_MS);
  state.slowTimer = setInterval(() => { if (!document.hidden) slowRefresh(); }, SLOW_REFRESH_MS);
}
document.addEventListener("visibilitychange", () => { if (!document.hidden && !$("#app").hidden) refresh(); });

/* ---------------- boot ---------------- */
(async function boot() {
  paintThemeButton();
  try {
    const r = await fetch("/monitor/api/overview", { headers: { "X-API-Key": state.key } });
    if (r.status === 401) { showLogin(state.key ? "The saved API key was refused." : ""); return; }
  } catch (_) { /* network trouble: start anyway, the loop will show Offline */ }
  start();
})();
