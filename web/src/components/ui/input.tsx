import * as React from "react";

import { cn } from "@/lib/utils";

function Input({ className, type, ...props }: React.ComponentProps<"input">) {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn(
        "border-slate-200 file:text-foreground placeholder:text-slate-400 selection:bg-indigo-500 selection:text-white flex h-11 w-full min-w-0 rounded-xl border bg-white/85 px-3.5 py-2 text-sm shadow-[0_1px_2px_rgba(15,23,42,0.04)] transition-[border-color,box-shadow,background-color] outline-none file:inline-flex file:h-7 file:border-0 file:bg-transparent file:text-sm file:font-medium disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 focus-visible:border-indigo-400 focus-visible:bg-white focus-visible:ring-[3px] focus-visible:ring-indigo-500/12 dark:border-white/12 dark:bg-white/[0.05] dark:placeholder:text-slate-500 dark:focus-visible:border-indigo-400 dark:focus-visible:bg-white/[0.07]",
        className,
      )}
      {...props}
    />
  );
}

export { Input };
