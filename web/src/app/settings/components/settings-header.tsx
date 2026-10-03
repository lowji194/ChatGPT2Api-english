"use client";

export function SettingsHeader() {
  return (
    <section className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
      <div className="space-y-1.5">
        <div className="text-xs font-bold tracking-[0.16em] text-indigo-600 uppercase dark:text-indigo-300">Configuration</div>
        <h1 className="text-2xl font-bold tracking-[-0.025em] text-slate-950 sm:text-3xl dark:text-white">Workspace settings</h1>
        <p className="max-w-2xl text-sm leading-6 text-slate-500 dark:text-slate-400">Manage API access, routing, backups, integrations, and runtime behavior.</p>
      </div>
    </section>
  );
}
