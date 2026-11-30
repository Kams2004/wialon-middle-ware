"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback } from "react";
import { ActivityFeed } from "@/components/ActivityFeed";
import { Kpis } from "@/components/Kpis";
import { LoadingState } from "@/components/Loading";
import { useOverview } from "@/components/OverviewProvider";
import { RouteHistory } from "@/components/RouteHistory";
import { ServicePanel } from "@/components/ServicePanel";
import { TagList } from "@/components/TagList";
import { Throughput } from "@/components/Throughput";
import { Card } from "@/components/ui";
import { LINK, TONE_COLOR } from "@/lib/status";

const TagMap = dynamic(() => import("@/components/TagMap"), { ssr: false, loading: () => <div className="map map-loading" /> });

export default function OverviewPage() {
  const { data } = useOverview();
  const router = useRouter();
  const path = usePathname();
  const params = useSearchParams();
  const tag = params.get("tag");
  // the selected Tag lives in the address (?tag=IMEI): shareable, and Back returns to the live map
  const select = useCallback((imei: string | null) => {
    router.push(imei ? `${path}?tag=${imei}` : path, { scroll: false });
  }, [router, path]);
  if (!data) return <LoadingState />;
  const ours = data.devices.filter((d) => d.allowed).length;
  const device = tag ? data.devices.find((d) => d.imei === tag) : undefined;
  return (
    <>
      <Kpis o={data} />
      <div className="grid-top">
        {device ? (
          <RouteHistory key={device.imei} device={device} others={data.devices} onPickTag={select} onClose={() => select(null)} />
        ) : (
          <Card title="Live map" sub="Last known position of every Tag · click a Tag to see its route here" className="map-card">
            <TagMap devices={data.devices} onSelect={select} />
            <div className="map-legend">
              {(["linked", "not_linked", "unknown", "not_allowed"] as const).map((l) =>
                <span key={l}><i className="dot" style={{ background: TONE_COLOR[LINK[l].tone] }} />{LINK[l].label}</span>)}
              <span><i className="dot" style={{ background: "var(--serious)" }} />Wialon unreachable</span>
              <span><i className="dot faded" style={{ background: "var(--neutral)" }} />Silent 24 h+</span>
            </div>
          </Card>
        )}
        <Card title={<>Tags <span className="count">{ours}</span></>}
          sub={device ? <>Click another Tag to switch · <Link href="/tags">registry →</Link></> : <Link href="/tags">Open the Tag registry →</Link>}
          className="side-card">
          <TagList devices={data.devices} selected={device?.imei} onPick={select} />
        </Card>
      </div>
      <div className="grid-bottom">
        <Card title="Recent activity" sub={<>Everything the bridge received, sent and decided · <Link href="/activity">full journal →</Link></>}>
          <ActivityFeed devices={data.devices} limit={40} maxHeight={760} />
        </Card>
        <div className="stack">
          <Throughput />
          <ServicePanel o={data} />
        </div>
      </div>
    </>
  );
}
