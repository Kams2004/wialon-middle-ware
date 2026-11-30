"use client";

import { useEffect, useRef, useState } from "react";
import type * as Leaflet from "leaflet";
import { bridge } from "@/lib/api";
import { ago, fmtFull } from "@/lib/format";
import { addressOf, useAddresses } from "@/lib/places";
import { LINK, POINT, TONE_COLOR, deviceTone } from "@/lib/status";
import type { Device, Position, WialonUnit } from "@/lib/types";

const esc = (v: unknown) => String(v ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

// SVG attributes set by Leaflet cannot use var(): resolve theme colours to real values
function cssColor(v: string): string {
  const m = /^var\((--[\w-]+)\)$/.exec(v);
  return m ? getComputedStyle(document.documentElement).getPropertyValue(m[1]).trim() : v;
}

interface Props {
  devices: Device[];
  focus?: string | null;           // highlight one Tag, dim the others
  track?: Position[] | null;       // draw this Tag's path
  onSelect?: (imei: string) => void;
  selected?: number | null;        // index in `track` of the highlighted point
  onPick?: (index: number) => void; // a point of the track was clicked
  showPoints?: boolean;            // draw every point of the track (default true)
  pathMode?: PathMode;             // the line of the route: whole, up to the selected point, or none
  flyTo?: boolean;                 // zoom right onto the selected point (a click), not just keep it in view
  className?: string;
}

export type PathMode = "full" | "progress" | "none";

const addrLine = (lat: number, lon: number, given?: Position["address"]) => {
  const a = given ?? addressOf(lat, lon);
  return a?.short ? `<span class="tip-addr">${esc(a.short)}</span><br>` : "";
};

// built when the tooltip opens, so an address that arrived meanwhile is shown
const pointTip = (p: Position) => {
  const s = POINT[p.status] ?? POINT.pending;
  return `<b>${esc(fmtFull(p.t))}</b><br>${addrLine(p.lat, p.lon, p.address)}${esc(s.label)}` + (p.pos_type ? ` · ${esc(p.pos_type)}` : "") +
    (p.speed != null ? ` · ${esc(p.speed)} km/h` : "") + `<br><span class="tip-coord">${p.lat.toFixed(5)}, ${p.lon.toFixed(5)}</span>`;
};

export default function TagMap({ devices, focus, track, onSelect, selected = null, onPick, showPoints = true,
  pathMode = "full", flyTo = false, className = "" }: Props) {
  const el = useRef<HTMLDivElement>(null);
  const L = useRef<typeof Leaflet | null>(null);
  const map = useRef<Leaflet.Map | null>(null);
  const layers = useRef<{ tags: Leaflet.LayerGroup; track: Leaflet.LayerGroup; sel: Leaflet.LayerGroup; units: Leaflet.LayerGroup;
    canvas: Leaflet.Canvas } | null>(null);
  const pick = useRef(onPick);
  pick.current = onPick;
  const fitted = useRef<string | null>(null);
  const [ready, setReady] = useState(false);
  const [themeTick, setThemeTick] = useState(0);

  // create the map once
  useEffect(() => {
    let cancelled = false;
    let ro: ResizeObserver | null = null;
    (async () => {
      const lib = (await import("leaflet")).default;
      if (cancelled || !el.current || map.current) return;
      L.current = lib;
      const m = lib.map(el.current, { worldCopyJump: true }).setView([4.05, 9.7], 12);
      lib.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 19,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      }).addTo(m);
      const tags = lib.layerGroup().addTo(m);
      const tr = lib.layerGroup().addTo(m);
      const sel = lib.layerGroup().addTo(m);
      const units = lib.layerGroup();
      lib.control.layers(undefined, { "Tags": tags, "Wialon units": units }, { collapsed: true }).addTo(m);
      lib.control.scale({ imperial: false }).addTo(m);
      m.on("overlayadd", async (e: Leaflet.LayersControlEvent) => {
        if (e.layer !== units) return;
        try {
          const r = await bridge<{ units: WialonUnit[] }>("monitor/api/wialon/units");
          units.clearLayers();
          for (const u of r.units) {
            if (u.lat == null || u.lon == null) continue;
            lib.marker([u.lat, u.lon], {
              icon: lib.divIcon({ className: "", iconSize: [14, 14], iconAnchor: [7, 7], html: '<div class="unit-pin"></div>' }),
            }).bindTooltip(`<b>${esc(u.name)}</b><br>Wialon unit · ${esc(ago(u.last_message_at))}`, { direction: "top" }).addTo(units);
          }
        } catch { /* shown as empty layer */ }
      });
      map.current = m;
      layers.current = { tags, track: tr, sel, units, canvas: lib.canvas({ padding: 0.5 }) };
      setReady(true);
      ro = new ResizeObserver(() => { if (map.current === m) m.invalidateSize(); });
      ro.observe(el.current);
    })();
    const onTheme = () => setThemeTick((t) => t + 1);
    window.addEventListener("themechange", onTheme);
    return () => {
      cancelled = true;
      ro?.disconnect();
      window.removeEventListener("themechange", onTheme);
      map.current?.remove();
      map.current = null;
    };
  }, []);

  // Tag markers
  useEffect(() => {
    const lib = L.current, m = map.current, ls = layers.current;
    if (!ready || !lib || !m || !ls) return;
    ls.tags.clearLayers();
    const placed = devices.filter((d) => d.position && d.position.lat != null);
    // Tags within ~30 m of each other share a spot: the top one shows the count
    const spots = new Map<string, Device[]>();
    for (const d of placed) {
      const key = `${Math.round(d.position!.lat / 0.0003)}:${Math.round(d.position!.lon / 0.0003)}`;
      spots.set(key, [...(spots.get(key) ?? []), d]);
    }
    for (const group of spots.values()) {
      group.sort((a, b) => Number(a.imei === focus) - Number(b.imei === focus));
      group.forEach((d, i) => {
        const p = d.position!;
        const top = i === group.length - 1;
        const sel = d.imei === focus;
        const dim = focus && !sel;
        const silent = d.communication.state !== "active";
        const size = sel ? 24 : 18;
        const badge = top && group.length > 1 ? `<span class="pin-count">${group.length}</span>` : "";
        const icon = lib.divIcon({
          className: "", iconSize: [size, size], iconAnchor: [size / 2, size / 2],
          html: `<div class="tag-pin${sel ? " sel" : ""}${dim ? " dim" : silent ? " stale" : ""}" style="background:${TONE_COLOR[deviceTone(d)]}">${badge}</div>`,
        });
        const tip = top && group.length > 1
          ? `<b>${group.length} Tags here</b><br>${group.map((g) => `${esc(g.name)} · ${esc(LINK[g.wialon.link].label)}`).join("<br>")}`
          : `<b>${esc(d.name)}</b><br>${addrLine(p.lat, p.lon, p.address)}${esc(LINK[d.wialon.link].label)} · last point ${esc(ago(p.t))}`;
        const mk = lib.marker([p.lat, p.lon], { icon, zIndexOffset: sel ? 1000 : top ? 500 : 0, riseOnHover: true })
          .bindTooltip(tip, { direction: "top", offset: [0, -10] }).addTo(ls.tags);
        if (onSelect) mk.on("click", () => onSelect(d.imei));
      });
    }
    // fit once per focus: everything on the overview, the Tag on its own page
    const key = focus ?? "*";
    if (fitted.current !== key && !track) {
      const pts = (focus ? placed.filter((d) => d.imei === focus) : placed).map((d) => [d.position!.lat, d.position!.lon] as [number, number]);
      if (pts.length === 1) m.setView(pts[0], 16);
      else if (pts.length) m.fitBounds(pts, { padding: [40, 40], maxZoom: 15 });
      if (pts.length) fitted.current = key;
    }
  }, [devices, focus, ready, onSelect, track, themeTick]);

  // track of the focused Tag: dim full path, bright travelled part, start (A) and end (B)
  const trackKey = track ? `${track.length}:${track[0]?.t}:${track[track.length - 1]?.t}` : "";
  const lastFit = useRef("");
  // only the "progress" line depends on the selection: other modes do not redraw when it moves
  const upto = pathMode === "progress" ? selected ?? (track ? track.length - 1 : -1) : -1;
  useEffect(() => {
    const lib = L.current, m = map.current, ls = layers.current;
    if (!ready || !lib || !m || !ls) return;
    ls.track.clearLayers();
    if (!track?.length) return;
    const latlngs = track.map((p) => [p.lat, p.lon] as [number, number]);
    const accent = cssColor("var(--accent)");
    if (latlngs.length > 1 && pathMode === "full") {
      lib.polyline(latlngs, { color: accent, weight: 3.5, opacity: 0.8, lineJoin: "round" }).addTo(ls.track);
    } else if (latlngs.length > 1 && pathMode === "progress") {
      lib.polyline(latlngs, { color: accent, weight: 3, opacity: 0.25, lineJoin: "round" }).addTo(ls.track);
      lib.polyline(latlngs.slice(0, upto + 1), { color: accent, weight: 4, opacity: 0.9, lineJoin: "round" }).addTo(ls.track);
    }
    if (showPoints) {
      track.forEach((p, i) => {
        const s = POINT[p.status] ?? POINT.pending;
        lib.circleMarker([p.lat, p.lon], {
          renderer: ls.canvas, radius: 4.5, color: "#fff", weight: 1.5, fillColor: cssColor(s.color),
          fillOpacity: pathMode !== "progress" || i <= upto ? 1 : 0.45,
        }).bindTooltip(() => pointTip(p), { direction: "top" }).on("click", () => pick.current?.(i)).addTo(ls.track);
      });
    }
    const end = (cls: string, text: string, title: string, ll: [number, number], i: number) =>
      lib.marker(ll, {
        icon: lib.divIcon({ className: "", iconSize: [26, 26], iconAnchor: [13, 13], html: `<div class="route-end ${cls}">${text}</div>` }),
        zIndexOffset: 900, keyboard: false,
      }).bindTooltip(() => `<b>${title}</b><br>${pointTip(track[i])}`, { direction: "top", offset: [0, -12] })
        .on("click", () => pick.current?.(i)).addTo(ls.track);
    end("start", "A", "Start of the period", latlngs[0], 0);
    if (latlngs.length > 1) end("finish", "B", "End of the period", latlngs[latlngs.length - 1], latlngs.length - 1);

    const fitKey = `${focus}:${trackKey}`;
    if (lastFit.current !== fitKey) {
      if (latlngs.length > 1) m.fitBounds(latlngs, { padding: [50, 50], maxZoom: 17 });
      else m.setView(latlngs[0], 16);
      lastFit.current = fitKey;
      fitted.current = focus ?? "*";
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trackKey, ready, focus, themeTick, upto, showPoints, pathMode]);

  // the selected point: a ring, its details, and the map moves to it
  useAddresses();               // re-render when addresses arrive
  const selAddr = selected != null && track?.[selected] ? addressOf(track[selected].lat, track[selected].lon)?.short ?? "" : "";
  const moved = useRef<string>("");
  useEffect(() => {
    const lib = L.current, m = map.current, ls = layers.current;
    if (!ready || !lib || !m || !ls) return;
    ls.sel.clearLayers();
    const p = selected != null ? track?.[selected] : null;
    if (!p) return;
    const ll: [number, number] = [p.lat, p.lon];
    lib.marker(ll, {
      icon: lib.divIcon({ className: "", iconSize: [34, 34], iconAnchor: [17, 17], html: '<div class="sel-ring"></div>' }),
      zIndexOffset: 1200, interactive: false, keyboard: false,
    }).addTo(ls.sel);
    lib.tooltip({ direction: "top", offset: [0, -16], permanent: true, className: "sel-tip" })
      .setLatLng(ll).setContent(`<span class="sel-n">#${selected! + 1}</span> ${pointTip(p)}`).addTo(ls.sel);
    // move only when the selection changes, not when its address arrives
    const moveKey = `${trackKey}:${selected}`;
    if (moved.current === moveKey) return;
    moved.current = moveKey;
    if (flyTo) m.flyTo(ll, Math.max(m.getZoom(), 17), { duration: 0.6 });        // a click: show exactly where
    else if (m.getZoom() < 15) m.setView(ll, 16);
    else if (!m.getBounds().pad(-0.15).contains(ll)) m.panTo(ll);              // replay: keep it in view
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, trackKey, ready, themeTick, selAddr]);

  return <div ref={el} className={`map ${className}`} role="region" aria-label="Map" />;
}
