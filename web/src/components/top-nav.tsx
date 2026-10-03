"use client";

import Link from "next/link";
import { useEffect, useState, type ComponentType } from "react";
import { Bot, Bug, ExternalLink, Images, LogOut, ScrollText, Settings2, Sparkles, UsersRound } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";

import { HeaderActions } from "@/components/header-actions";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import webConfig from "@/constants/common-env";
import { fetchThirdPartyApps, type ThirdPartyAppsSettings } from "@/lib/api";
import { getValidatedAuthSession } from "@/lib/auth-session";
import { cn } from "@/lib/utils";
import { clearStoredAuthSession, getDefaultRouteForRole, type StoredAuthSession } from "@/store/auth";

type NavItem = { href: string; label: string; icon: ComponentType<{ className?: string }> };

const adminNavItems: NavItem[] = [
  { href: "/accounts", label: "Accounts", icon: UsersRound },
  { href: "/image", label: "Generate", icon: Sparkles },
  { href: "/image-manager", label: "Library", icon: Images },
  { href: "/logs", label: "Activity", icon: ScrollText },
  { href: "/debug", label: "Playground", icon: Bug },
  { href: "/settings", label: "Settings", icon: Settings2 },
];
const userNavItems = [adminNavItems[1]];

function buildThirdPartyHref(appUrl: string, baseUrl: string, apiKey: string) {
  try {
    const target = new URL(appUrl.trim());
    target.searchParams.set("apiKey", apiKey);
    target.searchParams.set("baseUrl", baseUrl);
    return target.toString();
  } catch {
    return `${appUrl}${appUrl.includes("?") ? "&" : "?"}apiKey=${encodeURIComponent(apiKey)}&baseUrl=${encodeURIComponent(baseUrl)}`;
  }
}

function Brand({ href }: { href: string }) {
  return (
    <Link href={href} className="flex shrink-0 items-center gap-2.5 rounded-lg focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-white/30">
      <span className="flex size-9 items-center justify-center rounded-lg bg-white text-slate-950"><Bot className="size-5" aria-hidden="true" /></span>
      <span className="hidden leading-tight sm:block"><span className="block text-sm font-semibold text-white">GPT Console</span><span className="block text-xs text-slate-400">AI gateway</span></span>
    </Link>
  );
}

function MenuItems({ items, pathname, canvasEnabled, onCanvasOpen }: { items: NavItem[]; pathname: string; canvasEnabled: boolean; onCanvasOpen: () => void }) {
  return (
    <nav aria-label="Primary navigation" className="flex min-w-max items-center gap-1">
      {items.map((item) => {
        const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
        const Icon = item.icon;
        return (
          <Link key={item.href} href={item.href} aria-current={active ? "page" : undefined} className={cn("inline-flex h-9 items-center gap-2 rounded-md px-3 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-white/25", active ? "bg-white text-slate-950" : "text-slate-300 hover:bg-white/10 hover:text-white")}>
            <Icon className="size-4" aria-hidden="true" />{item.label}
          </Link>
        );
      })}
      {canvasEnabled ? <button type="button" onClick={onCanvasOpen} className="inline-flex h-9 items-center gap-2 rounded-md px-3 text-sm font-medium text-slate-300 transition-colors hover:bg-white/10 hover:text-white"><ExternalLink className="size-4" aria-hidden="true" />Canvas</button> : null}
    </nav>
  );
}

export function TopNav() {
  const pathname = usePathname();
  const router = useRouter();
  const [session, setSession] = useState<StoredAuthSession | null | undefined>(undefined);
  const [thirdPartyApps, setThirdPartyApps] = useState<ThirdPartyAppsSettings | null>(null);
  const [canvasOpen, setCanvasOpen] = useState(false);

  useEffect(() => {
    let active = true;
    void (async () => {
      if (pathname === "/login") { if (active) setSession(null); return; }
      const stored = await getValidatedAuthSession();
      if (active) setSession(stored);
    })();
    return () => { active = false; };
  }, [pathname]);

  useEffect(() => {
    if (!session) { setThirdPartyApps(null); return; }
    let active = true;
    const load = async () => { try { const data = await fetchThirdPartyApps(); if (active) setThirdPartyApps(data.third_party_apps); } catch { if (active) setThirdPartyApps(null); } };
    const reload = () => void load();
    void load(); window.addEventListener("third-party-apps-updated", reload);
    return () => { active = false; window.removeEventListener("third-party-apps-updated", reload); };
  }, [session]);

  if (pathname === "/login" || session === null) return null;
  if (session === undefined) return <div className="h-16 bg-slate-950" />;

  const items = session.role === "admin" ? adminNavItems : userNavItems;
  const home = getDefaultRouteForRole(session.role);
  const baseUrl = webConfig.apiUrl.replace(/\/$/, "") || window.location.origin;
  const canvas = thirdPartyApps?.infinite_canvas;
  const canvasHref = canvas?.enabled && canvas.url.trim() ? buildThirdPartyHref(canvas.url, baseUrl, session.key) : "";
  const logout = async () => { await clearStoredAuthSession(); router.replace("/login"); };

  return (
    <>
      <header className="sticky top-0 z-40 bg-slate-950 text-white shadow-lg shadow-slate-950/10">
        <div className="mx-auto flex h-16 w-full max-w-[1680px] items-center gap-4 px-4 sm:px-6 xl:px-8">
          <Brand href={home} />
          <div className="hidden min-w-0 flex-1 justify-center md:flex"><MenuItems items={items} pathname={pathname} canvasEnabled={Boolean(canvasHref)} onCanvasOpen={() => setCanvasOpen(true)} /></div>
          <div className="ml-auto flex items-center gap-1">
            <span className="mr-2 hidden items-center gap-2 text-xs text-slate-400 lg:inline-flex"><span className="size-2 rounded-full bg-emerald-400" />Operational</span>
            <div className="[&_button]:text-slate-300 [&_button:hover]:bg-white/10 [&_button:hover]:text-white"><HeaderActions showGithubText={false} /></div>
            <button type="button" onClick={() => void logout()} className="inline-flex size-10 items-center justify-center rounded-md text-slate-400 transition-colors hover:bg-white/10 hover:text-white" aria-label="Sign out"><LogOut className="size-4" /></button>
          </div>
        </div>
        <div className="hide-scrollbar overflow-x-auto border-t border-white/10 md:hidden"><div className="flex min-w-max px-3 py-1.5"><MenuItems items={items} pathname={pathname} canvasEnabled={Boolean(canvasHref)} onCanvasOpen={() => setCanvasOpen(true)} /></div></div>
      </header>

      <Dialog open={canvasOpen} onOpenChange={setCanvasOpen}>
        <DialogContent showCloseButton={false}><DialogHeader><DialogTitle>Open connected application?</DialogTitle><DialogDescription>Your endpoint and access key will be included automatically.</DialogDescription></DialogHeader><div className="max-h-28 overflow-auto break-all rounded-lg border border-border bg-muted p-3 font-mono text-xs">{canvasHref ? decodeURIComponent(canvasHref) : ""}</div><DialogFooter><DialogClose asChild><Button variant="outline">Cancel</Button></DialogClose><Button onClick={() => { if (canvasHref) window.open(canvasHref, "_blank", "noopener,noreferrer"); setCanvasOpen(false); }}>Open <ExternalLink className="size-4" /></Button></DialogFooter></DialogContent>
      </Dialog>
    </>
  );
}
