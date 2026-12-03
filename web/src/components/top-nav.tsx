"use client";

import Link from "next/link";
import { useEffect, useState, type ComponentType } from "react";
import { BookOpenText, Bot, Bug, Images, LogOut, KeyRound, ScrollText, Settings2, Sparkles, UsersRound } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";

import { HeaderActions } from "@/components/header-actions";
import { getValidatedAuthSession } from "@/lib/auth-session";
import { cn } from "@/lib/utils";
import { clearStoredAuthSession, getDefaultRouteForRole, type StoredAuthSession } from "@/store/auth";

type NavItem = { href: string; label: string; shortLabel: string; icon: ComponentType<{ className?: string }> };

const adminNavItems: NavItem[] = [
  { href: "/accounts", label: "Tài khoản", shortLabel: "Tài khoản", icon: UsersRound },
  { href: "/rentals", label: "Cho thuê API Key", shortLabel: "Cho thuê Key", icon: KeyRound },
  { href: "/image-manager", label: "Thư viện hình ảnh", shortLabel: "Thư viện", icon: Images },
  { href: "/logs", label: "Nhật ký hoạt động", shortLabel: "Nhật ký", icon: ScrollText },
  { href: "/debug", label: "Kiểm thử API", shortLabel: "Kiểm thử", icon: Bug },
  { href: "/api-docs", label: "Tài liệu API", shortLabel: "API Docs", icon: BookOpenText },
  { href: "/settings", label: "Cấu hình hệ thống", shortLabel: "Cấu hình", icon: Settings2 },
];
const userNavItems: NavItem[] = [{ href: "/image", label: "Tạo hình ảnh", shortLabel: "Tạo ảnh", icon: Sparkles }];

function Brand({ href }: { href: string }) {
  return <Link href={href} className="flex shrink-0 items-center gap-2 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"><span className="flex size-8 items-center justify-center rounded-lg bg-gradient-to-br from-blue-600 to-cyan-500 text-white"><Bot className="size-[17px]" aria-hidden="true" /></span><span className="hidden text-sm font-bold tracking-tight text-white sm:block">GPT Control</span></Link>;
}

function MenuItems({ items, pathname }: { items: NavItem[]; pathname: string }) {
  return <nav aria-label="Điều hướng chính" className="flex min-w-max items-center gap-1">{items.map((item) => { const active = pathname === item.href || pathname.startsWith(`${item.href}/`); const Icon = item.icon; return <Link key={item.href} href={item.href} aria-current={active ? "page" : undefined} className={cn("inline-flex h-9 items-center gap-1.5 rounded-lg px-3 text-[13px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40", active ? "bg-white text-slate-950 shadow-sm" : "text-slate-300 hover:bg-white/10 hover:text-white")}><Icon className="size-4" aria-hidden="true" /><span>{item.shortLabel}</span></Link>; })}</nav>;
}

function LocaleFlag({ locale }: { locale: "vi" | "en" }) {
  if (locale === "vi") {
    return (
      <span className="inline-flex h-4 w-6 shrink-0 overflow-hidden rounded-[3px] shadow-sm ring-1 ring-white/25" aria-hidden="true">
        <svg viewBox="0 0 24 16" className="h-full w-full" focusable="false">
          <rect width="24" height="16" fill="#da251d" />
          <path d="M12 3.1l1.12 3.45h3.63l-2.94 2.13 1.12 3.46L12 10l-2.93 2.14 1.12-3.46-2.94-2.13h3.63L12 3.1z" fill="#ffdf00" />
        </svg>
      </span>
    );
  }

  return (
    <span className="inline-flex h-4 w-6 shrink-0 overflow-hidden rounded-[3px] shadow-sm ring-1 ring-white/25" aria-hidden="true">
      <svg viewBox="0 0 24 16" className="h-full w-full" focusable="false">
        <rect width="24" height="16" fill="#fff" />
        {[0, 4, 8, 12].map((y) => <rect key={y} y={y} width="24" height="2" fill="#b22234" />)}
        <rect width="10" height="9" fill="#3c3b6e" />
        <g fill="#fff">
          <circle cx="2" cy="2" r="0.7" /><circle cx="5" cy="2" r="0.7" /><circle cx="8" cy="2" r="0.7" />
          <circle cx="3.5" cy="4.5" r="0.7" /><circle cx="6.5" cy="4.5" r="0.7" />
          <circle cx="2" cy="7" r="0.7" /><circle cx="5" cy="7" r="0.7" /><circle cx="8" cy="7" r="0.7" />
        </g>
      </svg>
    </span>
  );
}

export function TopNav() {
  const pathname = usePathname();
  const router = useRouter();
  const [session, setSession] = useState<StoredAuthSession | null | undefined>(undefined);
  const [locale, setLocale] = useState<"vi" | "en">("vi");

  useEffect(() => { let active = true; void (async () => { if (pathname === "/login") { if (active) setSession(null); return; } const stored = await getValidatedAuthSession(); if (active) setSession(stored); })(); return () => { active = false; }; }, [pathname]);
  useEffect(() => {
    let active = true;
    void fetch("/api/locale", { credentials: "same-origin" })
      .then((response) => response.json())
      .then((data) => { if (active) setLocale(data?.locale === "en" ? "en" : "vi"); })
      .catch(() => undefined);
    return () => { active = false; };
  }, []);

  if (pathname === "/login" || session === null) return null;
  if (session === undefined) return <div className="h-14 bg-slate-950" />;

  const items = session.role === "admin" ? adminNavItems : userNavItems;
  const home = getDefaultRouteForRole(session.role);
  const logout = async () => { await clearStoredAuthSession(); router.replace("/login"); };
  const switchLocale = () => {
    const nextLocale = locale === "vi" ? "en" : "vi";
    const secure = window.location.protocol === "https:" ? "; Secure" : "";
    document.cookie = `app_locale=${nextLocale}; Path=/; Max-Age=31536000; SameSite=Lax${secure}`;
    window.location.reload();
  };

  return <>
    <header className="sticky top-0 z-40 bg-slate-950 text-white shadow-sm">
      <div className="mx-auto flex h-14 w-full max-w-[1680px] items-center gap-3 px-3 sm:px-5 lg:px-6">
        <Brand href={home} />
        <div className="hidden min-w-0 flex-1 justify-center md:flex"><MenuItems items={items} pathname={pathname} /></div>
        <div className="ml-auto flex items-center gap-1"><span className="mr-1 hidden items-center gap-1.5 text-xs text-slate-400 lg:inline-flex"><span className="size-2 rounded-full bg-emerald-400" />Ổn định</span><button type="button" onClick={switchLocale} className="inline-flex h-9 items-center gap-2 rounded-lg border border-white/15 bg-white/5 px-2.5 text-xs font-semibold text-white transition hover:bg-white/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50" aria-label={locale === "vi" ? "Switch to English" : "Chuyển sang tiếng Việt"} title={locale === "vi" ? "English" : "Tiếng Việt"}><LocaleFlag locale={locale} /><span>{locale.toUpperCase()}</span></button><div className="[&_button]:text-slate-300 [&_button:hover]:bg-white/10 [&_button:hover]:text-white"><HeaderActions showGithubText={false} /></div><button type="button" onClick={() => void logout()} className="flex size-9 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-white/10 hover:text-white" aria-label="Đăng xuất" title="Đăng xuất"><LogOut className="size-4" /></button></div>
      </div>
      <div className="hide-scrollbar overflow-x-auto border-t border-white/10 md:hidden"><div className="flex min-w-max px-2 py-1"><MenuItems items={items} pathname={pathname} /></div></div>
    </header>
  </>;
}
