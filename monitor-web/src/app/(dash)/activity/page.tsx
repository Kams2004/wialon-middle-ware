"use client";

import { ActivityFeed } from "@/components/ActivityFeed";
import { LoadingState } from "@/components/Loading";
import { useOverview } from "@/components/OverviewProvider";
import { Card } from "@/components/ui";

export default function ActivityPage() {
  const { data } = useOverview();
  if (!data) return <LoadingState />;
  return (
    <Card title="Activity journal"
      sub={`Every push, poll, Wialon login and delivery, error and admin action · kept ${data.event_days} days`}>
      <ActivityFeed devices={data.devices} limit={100} />
    </Card>
  );
}
