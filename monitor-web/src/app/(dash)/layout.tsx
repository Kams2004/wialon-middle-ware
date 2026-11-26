import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { OverviewProvider } from "@/components/OverviewProvider";
import { SessionProvider } from "@/components/Session";
import { TopBar } from "@/components/TopBar";
import { SESSION_COOKIE, verifySession } from "@/lib/session";

export default async function DashLayout({ children }: { children: React.ReactNode }) {
  const user = await verifySession((await cookies()).get(SESSION_COOKIE)?.value);
  if (!user) redirect("/login");
  return (
    <SessionProvider user={user}>
      <OverviewProvider>
        <div className="app">
          <TopBar />
          <main className="main">{children}</main>
          <div className="toast" id="toast" role="status" hidden />
        </div>
      </OverviewProvider>
    </SessionProvider>
  );
}
