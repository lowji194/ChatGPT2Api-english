import type { Metadata, Viewport } from "next";
import { Toaster } from "sonner";
import "./globals.css";
import { ThemeScript } from "@/components/theme-script";
import { TopNav } from "@/components/top-nav";

export const metadata: Metadata = {
  title: "GPT Console",
  description: "AI gateway operations console",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f7f8fc" },
    { media: "(prefers-color-scheme: dark)", color: "#080b12" },
  ],
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <ThemeScript />
      </head>
      <body className="antialiased">
        <Toaster position="top-center" richColors offset={48} />
        <main className="app-canvas min-h-screen overflow-x-hidden text-slate-950 dark:text-slate-100">
          <div className="mx-auto flex min-h-screen w-full max-w-[1920px] flex-col lg:flex-row">
            <TopNav />
            <div className="flex min-w-0 flex-1 flex-col gap-5 px-4 py-5 pb-[calc(env(safe-area-inset-bottom)+1.25rem)] sm:px-6 sm:py-7 lg:px-8 xl:px-10">
              {children}
            </div>
          </div>
        </main>
      </body>
    </html>
  );
}
