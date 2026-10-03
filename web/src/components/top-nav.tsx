"use client";

import Link from "next/link";
import { useEffect, useState, type ComponentType } from "react";
import { Bot, Bug, ExternalLink, Images, LogOut, Menu, ScrollText, Settings2, ShieldCheck, Sparkles, UsersRound } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";

import { HeaderActions } from "@/components/header-actions";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Sheet, SheetClose, SheetContent, SheetFooter, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import webConfig from "@/constants/common-env";
import { fetchThirdPartyApps, type ThirdPartyAppsSettings } from "@/lib/api";
import { getValidatedAuthSession } from "@/lib/auth-session";
import { cn } from "@/lib/utils";
import { clearStoredAuthSession, type StoredAuthSession } from "@/store/auth";

type NavItem = {
  href: string;
  label: string;
  description: string;
  icon: ComponentType<{ className?: string }>;
};

const adminNavItems: NavItem[] = [
  { href: "/image", label: "Generate", description: "Create with AI", icon: Sparkles },
  { href: "/accounts", label: "Accounts", description: "Pool & quotas", icon: UsersRound },
  { href: "/image-manager", label: "Library", description: "Generated assets", icon: Images },
  { href: "/logs", label: "Activity", description: "Requests & events", icon: ScrollText },
  { href: "/debug", label: "Playground", description: "Developer tools", icon: Bug },
  { href: "/settings", label: "Settings", description: "API & system", icon: Settings2 },
];

const userNavItems = [adminNavItems[0]];

function buildThirdPartyHref(appUrl: string, baseUrl: string, apiKey: string) {
  const url = appUrl.trim();
  try {
    const target = new URL(url);
    target.searchParams.set("apiKey", apiKey);
    target.searchParams.set("baseUrl", baseUrl);
    return target.toString();
  } catch {
    return `${url}${url.includes("?") ? "&" : "?"}apiKey=${encodeURIComponent(apiKey)}&baseUrl=${encodeURIComponent(baseUrl)}`;
  }
}

function Brand() {
  return (
    <Link href="/image" className="group flex min-w-0 items-center gap-3 rounded-xl focus-visible:outline-none">
      <span className="relative flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-gradient-to-br from-indigo-500 via-violet-500 to-cyan-400 text-white shadow-[0_10px_28px_-12px_rgba(99,102,241,0.9)]">
        <Bot className="size-5" aria-hidden="true" />
        <span className="absolute inset-x-2 top-0 h-px bg-white/70" />
      </span>
      <span className="min-w-0">
        <span className="block truncate text-sm font-bold tracking-tight text-slate-950 dark:text-white">GPT Console</span>
        <span className="block truncate text-[11px] font-medium text-slate-500 dark:text-slate-400">AI gateway workspace</span>
      </span>
    </Link>
  );
}

function Navigation({ items, pathname, canvasEnabled, onCanvasOpen, mobile = false }: {
  items: NavItem[];
  pathname: string;
  canvasEnabled: boolean;
  onCanvasOpen: () => void;
  mobile?: boolean;
}) {
  return (
    <nav aria-label="Primary navigation" className="space-y-1.5">
      {items.map((item) => {
        const active = pathname === item.href || (item.href !== "/image" && pathname.startsWith(`${item.href}/`));
        const Icon = item.icon;
        const link = (
          <Link href={item.href} aria-current={active ? "page" : undefined} className={cn(
            "group flex min-h-12 items-center gap-3 rounded-xl px-3 text-sm transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/70",
            active
              ? "bg-indigo-50 text-indigo-700 shadow-[inset_0_0_0_1px_rgba(99,102,241,0.10)] dark:bg-indigo-500/12 dark:text-indigo-300"
              : "text-slate-600 hover:bg-slate-100/80 hover:text-slate-950 dark:text-slate-400 dark:hover:bg-white/[0.06] dark:hover:text-white",
          )}>
            <span className={cn(
              "flex size-9 shrink-0 items-center justify-center rounded-lg transition-colors",
              active
                ? "bg-white text-indigo-600 shadow-sm dark:bg-indigo-400/15 dark:text-indigo-300"
                : "bg-slate-100/80 text-slate-500 group-hover:bg-white group-hover:text-slate-800 dark:bg-white/[0.05] dark:text-slate-500 dark:group-hover:text-slate-200",
            )}>
              <Icon className="size-[18px]" aria-hidden="true" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate font-semibold">{item.label}</span>
              <span className="block truncate text-[11px] font-normal text-slate-400 dark:text-slate-500">{item.description}</span>
            </span>
            {active ? <span className="size-1.5 rounded-full bg-indigo-500" aria-hidden="true" /> : null}
          </Link>
        );
        return mobile ? <SheetClose asChild key={item.href}>{link}</SheetClose> : <div key={item.href}>{link}</div>;
      })}

      {canvasEnabled ? (
        <button type="button" onClick={onCanvasOpen} className="group flex min-h-12 w-full cursor-pointer items-center gap-3 rounded-xl px-3 text-left text-sm text-slate-600 transition-colors hover:bg-slate-100/80 hover:text-slate-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/70 dark:text-slate-400 dark:hover:bg-white/[0.06] dark:hover:text-white">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-slate-100/80 text-slate-500 group-hover:bg-white dark:bg-white/[0.05] dark:text-slate-500">
            <ExternalLink className="size-[18px]" aria-hidden="true" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate font-semibold">Infinite canvas</span>
            <span className="block truncate text-[11px] text-slate-400 dark:text-slate-500">Open connected app</span>
          </span>
        </button>
      ) : null}
    </nav>
  );
}

export function TopNav() {
  const pathname = usePathname();
  const router = useRouter();
  const [session, setSession] = useState<StoredAuthSession | null | undefined>(undefined);
  const [thirdPartyApps, setThirdPartyApps] = useState<ThirdPartyAppsSettings | null>(null);
  const [isCanvasDialogOpen, setIsCanvasDialogOpen] = useState(false);

  useEffect(() => {
    let active = true;
    const load = async () => {
      if (pathname === "/login") {
        if (active) setSession(null);
        return;
      }
      const storedSession = await getValidatedAuthSession();
      if (active) setSession(storedSession);
    };
    void load();
    return () => { active = false; };
  }, [pathname]);

  useEffect(() => {
    if (!session) {
      setThirdPartyApps(null);
      return;
    }
    let active = true;
    const load = async () => {
      try {
        const data = await fetchThirdPartyApps();
        if (active) setThirdPartyApps(data.third_party_apps);
      } catch {
        if (active) setThirdPartyApps(null);
      }
    };
    const reload = () => void load();
    void load();
    window.addEventListener("third-party-apps-updated", reload);
    return () => {
      active = false;
      window.removeEventListener("third-party-apps-updated", reload);
    };
  }, [session]);

  if (pathname === "/login" || session === null) return null;

  if (session === undefined) {
    return (
      <>
        <div className="h-16 shrink-0 border-b border-slate-200/70 bg-white/70 backdrop-blur lg:hidden dark:border-white/10 dark:bg-slate-950/70" />
        <aside className="hidden w-[272px] shrink-0 border-r border-slate-200/70 bg-white/70 lg:block dark:border-white/10 dark:bg-slate-950/60" />
      </>
    );
  }

  const navItems = session.role === "admin" ? adminNavItems : userNavItems;
  const roleLabel = session.role === "admin" ? "Administrator" : "Member";
  const displayName = session.name.trim() || roleLabel;
  const baseUrl = webConfig.apiUrl.replace(/\/$/, "") || window.location.origin;
  const canvas = thirdPartyApps?.infinite_canvas;
  const canvasHref = canvas?.enabled && canvas.url.trim() ? buildThirdPartyHref(canvas.url, baseUrl, session.key) : "";
  const canvasDisplayHref = canvasHref ? decodeURIComponent(canvasHref) : "";

  const handleLogout = async () => {
    await clearStoredAuthSession();
    router.replace("/login");
  };
  const handleCanvasOpen = () => { if (canvasHref) setIsCanvasDialogOpen(true); };
  const confirmCanvasOpen = () => {
    if (canvasHref) window.open(canvasHref, "_blank", "noopener,noreferrer");
    setIsCanvasDialogOpen(false);
  };

  return (
    <>
      <header className="sticky top-0 z-40 flex h-16 shrink-0 items-center justify-between border-b border-slate-200/70 bg-white/80 px-4 backdrop-blur-xl sm:px-6 lg:hidden dark:border-white/10 dark:bg-slate-950/80">
        <Brand />
        <div className="flex items-center gap-1.5">
          <HeaderActions showGithubText={false} />
          <Sheet>
            <SheetTrigger className="inline-flex size-11 cursor-pointer items-center justify-center rounded-xl text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/70 dark:text-slate-300 dark:hover:bg-white/10 dark:hover:text-white">
              <Menu className="size-5" aria-hidden="true" /><span className="sr-only">Open navigation</span>
            </SheetTrigger>
            <SheetContent side="left" className="flex w-[min(88vw,340px)] flex-col border-slate-200 bg-white p-4 dark:border-white/10 dark:bg-slate-950">
              <SheetHeader className="px-1 pt-1 text-left"><SheetTitle><Brand /></SheetTitle></SheetHeader>
              <div className="mt-6 flex-1 overflow-y-auto">
                <Navigation items={navItems} pathname={pathname} canvasEnabled={Boolean(canvasHref)} onCanvasOpen={handleCanvasOpen} mobile />
              </div>
              <SheetFooter className="border-t border-slate-200 pt-4 dark:border-white/10">
                <div className="flex items-center gap-3 rounded-xl bg-slate-50 px-3 py-3 dark:bg-white/[0.04]">
                  <span className="flex size-9 items-center justify-center rounded-lg bg-indigo-100 text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300"><ShieldCheck className="size-[18px]" aria-hidden="true" /></span>
                  <span className="min-w-0 flex-1"><span className="block truncate text-sm font-semibold">{displayName}</span><span className="block text-xs text-slate-500">{roleLabel}</span></span>
                  <button type="button" onClick={() => void handleLogout()} className="flex size-10 cursor-pointer items-center justify-center rounded-lg text-slate-500 hover:bg-white hover:text-rose-600 dark:hover:bg-white/10" aria-label="Sign out"><LogOut className="size-4" /></button>
                </div>
              </SheetFooter>
            </SheetContent>
          </Sheet>
        </div>
      </header>

      <aside className="sticky top-0 hidden h-screen w-[272px] shrink-0 flex-col border-r border-slate-200/70 bg-white/72 px-4 py-5 backdrop-blur-xl lg:flex dark:border-white/10 dark:bg-slate-950/62">
        <div className="px-2"><Brand /></div>
        <div className="mt-8 flex-1 overflow-y-auto">
          <p className="mb-3 px-3 text-[10px] font-bold tracking-[0.18em] text-slate-400 uppercase dark:text-slate-500">Workspace</p>
          <Navigation items={navItems} pathname={pathname} canvasEnabled={Boolean(canvasHref)} onCanvasOpen={handleCanvasOpen} />
        </div>
        <div className="space-y-3 border-t border-slate-200/80 pt-4 dark:border-white/10">
          <div className="flex items-center justify-between px-2">
            <span className="inline-flex items-center gap-2 text-xs font-medium text-slate-500 dark:text-slate-400">
              <span className="relative flex size-2"><span className="absolute inline-flex size-full animate-ping rounded-full bg-emerald-400 opacity-60" /><span className="relative inline-flex size-2 rounded-full bg-emerald-500" /></span>
              System operational
            </span>
            <HeaderActions showGithubText={false} />
          </div>
          <div className="flex items-center gap-3 rounded-xl border border-slate-200/70 bg-white/80 px-3 py-3 shadow-sm dark:border-white/10 dark:bg-white/[0.04]">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-indigo-100 text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300"><ShieldCheck className="size-[18px]" aria-hidden="true" /></span>
            <span className="min-w-0 flex-1"><span className="block truncate text-sm font-semibold text-slate-900 dark:text-white">{displayName}</span><span className="block text-[11px] text-slate-500 dark:text-slate-400">{roleLabel}</span></span>
            <button type="button" onClick={() => void handleLogout()} className="flex size-10 cursor-pointer items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-rose-50 hover:text-rose-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500/50 dark:hover:bg-rose-500/10" aria-label="Sign out"><LogOut className="size-4" aria-hidden="true" /></button>
          </div>
        </div>
      </aside>

      <Dialog open={isCanvasDialogOpen} onOpenChange={setIsCanvasDialogOpen}>
        <DialogContent showCloseButton={false} className="rounded-2xl p-6">
          <DialogHeader className="gap-2">
            <DialogTitle>Open connected application?</DialogTitle>
            <DialogDescription className="text-sm leading-6">Your current API endpoint and access key will be included in the link so the connected application can configure itself automatically.</DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <div className="text-xs font-semibold text-slate-500">Destination</div>
            <div className="max-h-28 overflow-auto break-all rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-xs leading-5 text-slate-700 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-300">{canvasDisplayHref}</div>
          </div>
          <DialogFooter className="pt-2">
            <DialogClose asChild><Button type="button" variant="outline">Cancel</Button></DialogClose>
            <Button type="button" onClick={confirmCanvasOpen}>Open application <ExternalLink className="size-4" /></Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
