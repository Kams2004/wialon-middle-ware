"use client";

import { useEffect, useRef, useState } from "react";
import type * as Leaflet from "leaflet";
import { bridge } from "@/lib/api";
import { ago, fmtDateTime } from "@/lib/format";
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
  className?: string;
}

export default function TagMap({ devices, focus, track, onSelect, className = "" }: Props) {
  const el = useRef<HTMLDivElement>(null);
  const L = useRef<typeof Leaflet | null>(null);
  const map = useRef<Leaflet.Map | null>(null);
  const layers = useRef<{ tags: Leaflet.LayerGroup; track: Leaflet.LayerGroup; units: Leaflet.LayerGroup } | null>(null);
  const fitted = useRef<string | null>(null);
  const [ready, setReady] = useState(false);
  const [themeTick, setThemeTick] = useState(0);

  // create the map once
  useEffect(() => {
    let cancelled = false;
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
      layers.current = { tags, track: tr, units };
      setReady(true);
      const ro = new ResizeObserver(() => m.invalidateSize());
      ro.observe(el.current);
    })();
    const onTheme = () => setThemeTick((t) => t + 1);
    window.addEventListener("themechange", onTheme);
    return () => { cancelled = true; window.removeEventListener("themechange", onTheme); map.current?.remove(); map.current = null; };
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
          : `<b>${esc(d.name)}</b><br>${esc(LINK[d.wialon.link].label)} · last point ${esc(ago(p.t))}`;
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

  // track of the focused Tag
  const trackKey = track ? `${track.length}:${track[0]?.t}:${track[track.length - 1]?.t}` : "";
  const lastFit = useRef("");
  useEffect(() => {
    const lib = L.current, m = map.current, ls = layers.current;
    if (!ready || !lib || !m || !ls) return;
    ls.track.clearLayers();
    if (!track?.length) return;
    const latlngs = track.filter((p) => p.lat != null).map((p) => [p.lat, p.lon] as [number, number]);
    if (latlngs.length > 1) {
      lib.polyline(latlngs, { color: cssColor("var(--accent)"), weight: 3, opacity: 0.75, lineJoin: "round" }).addTo(ls.track);
    }
    track.forEach((p, i) => {
      const s = POINT[p.status] ?? POINT.pending;
      const last = i === track.length - 1;
      lib.circleMarker([p.lat, p.lon], {
        radius: last ? 7 : 4.5, color: "#fff", weight: last ? 3 : 1.5, fillColor: cssColor(s.color), fillOpacity: 1,
      }).bindTooltip(`<b>${esc(fmtDateTime(p.t))}</b><br>${esc(s.label)}` +
        (p.pos_type ? ` · ${esc(p.pos_type)}` : "") + (p.speed != null ? ` · ${esc(p.speed)} km/h` : ""), { direction: "top" })
        .addTo(ls.track);
    });
    const fitKey = `${focus}:${track.length ? track[0].t : ""}`;
    if (lastFit.current !== fitKey) {
      if (latlngs.length > 1) m.fitBounds(latlngs, { padding: [50, 50], maxZoom: 17 });
      else m.setView(latlngs[0], 16);
      lastFit.current = fitKey;
      fitted.current = focus ?? "*";
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trackKey, ready, focus, themeTick]);

  return <div ref={el} className={`map ${className}`} role="region" aria-label="Map" />;
}
