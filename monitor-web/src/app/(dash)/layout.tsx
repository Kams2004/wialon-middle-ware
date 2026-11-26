import { OverviewProvider } from "@/components/OverviewProvider";
import { TopBar } from "@/components/TopBar";

export default function DashLayout({ children }: { children: React.ReactNode }) {
  return (
    <OverviewProvider>
      <div className="app">
        <TopBar />
        <main className="main">{children}</main>
        <div className="toast" id="toast" role="status" hidden />
      </div>
    </OverviewProvider>
  );
}
