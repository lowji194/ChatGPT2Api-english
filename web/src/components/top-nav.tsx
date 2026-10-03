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
      <span className="relative flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-primary text-primary-foreground shadow-sm">
        <Bot className="size-5" aria-hidden="true" />
      </span>
      <span className="min-w-0">
        <span className="block truncate text-sm font-semibold tracking-tight text-foreground">GPT Console</span>
        <span className="block truncate text-xs text-muted-foreground">AI gateway</span>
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
    <nav aria-label="Primary navigation" className="space-y-1">
      {items.map((item) => {
        const active = pathname === item.href || (item.href !== "/image" && pathname.startsWith(`${item.href}/`));
        const Icon = item.icon;
        const link = (
          <Link href={item.href} aria-current={active ? "page" : undefined} className={cn(
            "group flex min-h-11 items-center gap-3 rounded-lg px-2.5 text-sm transition-colors duration-150 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
            active
              ? "bg-sidebar-accent text-sidebar-accent-foreground"
              : "text-muted-foreground hover:bg-sidebar-accent/70 hover:text-foreground",
          )}>
            <span className={cn(
              "flex size-8 shrink-0 items-center justify-center rounded-md transition-colors",
              active
                ? "bg-card text-primary shadow-sm"
                : "bg-muted text-muted-foreground group-hover:text-foreground",
            )}>
              <Icon className="size-[18px]" aria-hidden="true" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate font-semibold">{item.label}</span>
              <span className="block truncate text-xs font-normal text-muted-foreground">{item.description}</span>
            </span>
            {active ? <span className="size-1.5 rounded-full bg-primary" aria-hidden="true" /> : null}
          </Link>
        );
        return mobile ? <SheetClose asChild key={item.href}>{link}</SheetClose> : <div key={item.href}>{link}</div>;
      })}

      {canvasEnabled ? (
        <button type="button" onClick={onCanvasOpen} className="group flex min-h-11 w-full items-center gap-3 rounded-lg px-2.5 text-left text-sm text-muted-foreground transition-colors hover:bg-sidebar-accent/70 hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground group-hover:text-foreground">
            <ExternalLink className="size-[18px]" aria-hidden="true" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate font-semibold">Infinite canvas</span>
            <span className="block truncate text-xs">Open connected app</span>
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
        <div className="h-14 shrink-0 border-b border-border bg-card lg:hidden" />
        <aside className="hidden w-60 shrink-0 border-r border-border bg-sidebar lg:block" />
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
      <header className="sticky top-0 z-40 flex h-14 shrink-0 items-center justify-between border-b border-border bg-card/95 px-4 backdrop-blur sm:px-5 lg:hidden">
        <Brand />
        <div className="flex items-center gap-1.5">
          <HeaderActions showGithubText={false} />
          <Sheet>
            <SheetTrigger className="inline-flex size-10 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30">
              <Menu className="size-5" aria-hidden="true" /><span className="sr-only">Open navigation</span>
            </SheetTrigger>
            <SheetContent side="left" className="flex w-[min(88vw,320px)] flex-col border-border bg-sidebar p-3">
              <SheetHeader className="px-1 pt-1 text-left"><SheetTitle><Brand /></SheetTitle></SheetHeader>
              <div className="mt-5 flex-1 overflow-y-auto">
                <Navigation items={navItems} pathname={pathname} canvasEnabled={Boolean(canvasHref)} onCanvasOpen={handleCanvasOpen} mobile />
              </div>
              <SheetFooter className="border-t border-border pt-3">
                <div className="flex items-center gap-3 rounded-lg bg-muted px-3 py-2.5">
                  <span className="flex size-8 items-center justify-center rounded-md bg-primary/10 text-primary"><ShieldCheck className="size-4" aria-hidden="true" /></span>
                  <span className="min-w-0 flex-1"><span className="block truncate text-sm font-semibold">{displayName}</span><span className="block text-xs text-muted-foreground">{roleLabel}</span></span>
                  <button type="button" onClick={() => void handleLogout()} className="flex size-10 items-center justify-center rounded-lg text-muted-foreground hover:bg-card hover:text-destructive" aria-label="Sign out"><LogOut className="size-4" /></button>
                </div>
              </SheetFooter>
            </SheetContent>
          </Sheet>
        </div>
      </header>

      <aside className="sticky top-0 hidden h-screen w-60 shrink-0 flex-col border-r border-border bg-sidebar px-3 py-4 lg:flex">
        <div className="px-2"><Brand /></div>
        <div className="mt-6 flex-1 overflow-y-auto">
          <p className="mb-2 px-2.5 text-xs font-semibold text-muted-foreground">Workspace</p>
          <Navigation items={navItems} pathname={pathname} canvasEnabled={Boolean(canvasHref)} onCanvasOpen={handleCanvasOpen} />
        </div>
        <div className="space-y-2.5 border-t border-border pt-3">
          <div className="flex items-center justify-between px-2">
            <span className="inline-flex items-center gap-2 text-xs font-medium text-muted-foreground">
              <span className="relative flex size-2"><span className="absolute inline-flex size-full animate-ping rounded-full bg-emerald-400 opacity-60" /><span className="relative inline-flex size-2 rounded-full bg-emerald-500" /></span>
              System operational
            </span>
            <HeaderActions showGithubText={false} />
          </div>
          <div className="flex items-center gap-3 rounded-lg border border-border bg-card px-2.5 py-2.5 shadow-sm">
            <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary"><ShieldCheck className="size-4" aria-hidden="true" /></span>
            <span className="min-w-0 flex-1"><span className="block truncate text-sm font-semibold text-foreground">{displayName}</span><span className="block text-xs text-muted-foreground">{roleLabel}</span></span>
            <button type="button" onClick={() => void handleLogout()} className="flex size-10 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-destructive/20" aria-label="Sign out"><LogOut className="size-4" aria-hidden="true" /></button>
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
            <div className="text-xs font-semibold text-muted-foreground">Destination</div>
            <div className="max-h-28 overflow-auto break-all rounded-lg border border-border bg-muted px-3 py-2 font-mono text-xs leading-5 text-foreground">{canvasDisplayHref}</div>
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
