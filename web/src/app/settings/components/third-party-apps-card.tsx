"use client";

import { ExternalLink, LoaderCircle, Save } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";

import { useSettingsStore } from "../store";

export function ThirdPartyAppsCard() {
  const config = useSettingsStore((state) => state.config);
  const isLoadingConfig = useSettingsStore((state) => state.isLoadingConfig);
  const isSavingConfig = useSettingsStore((state) => state.isSavingConfig);
  const setInfiniteCanvasField = useSettingsStore((state) => state.setInfiniteCanvasField);
  const saveConfig = useSettingsStore((state) => state.saveConfig);

  if (isLoadingConfig || !config?.third_party_apps) {
    return (
      <Card className="rounded-2xl border-border/80 bg-card/90 shadow-sm">
        <CardContent className="flex items-center justify-center p-10">
          <LoaderCircle className="size-5 animate-spin text-muted-foreground" />
        </CardContent>
      </Card>
    );
  }

  const canvas = config.third_party_apps.infinite_canvas;

  return (
    <Card className="rounded-2xl border-border/80 bg-card/90 shadow-sm">
      <CardContent className="space-y-5 p-6">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <div className="flex items-center gap-2 text-base font-semibold text-foreground">
              <ExternalLink className="size-5 text-muted-foreground" />
              {"Infinite Canvas Entry"}
            </div>
            <p className="mt-1 text-xs leading-6 text-muted-foreground">{"After turning it on, the entrance will be displayed in the top navigation, and the project address and current key will be automatically attached when jumping."}</p>
          </div>
          <span className={`rounded-full px-3 py-1 text-xs ${canvas.enabled ? "bg-emerald-50 text-emerald-700" : "bg-muted text-muted-foreground"}`}>
            {canvas.enabled ? "Enabled" : "Disabled"}
          </span>
        </div>

        <div className="space-y-4 rounded-xl border border-border bg-card px-4 py-3">
          <label className="flex items-center gap-3 text-sm text-foreground/80">
            <Checkbox
              checked={Boolean(canvas.enabled)}
              onCheckedChange={(checked) => setInfiniteCanvasField("enabled", Boolean(checked))}
            />
            {"Enable infinite canvas"}
          </label>
          <div className="space-y-2">
            <label className="text-sm text-foreground/80">{"Unlimited canvas address"}</label>
            <Input
              value={canvas.url}
              onChange={(event) => setInfiniteCanvasField("url", event.target.value)}
              placeholder="https://canvas.best"
              className="h-10 rounded-xl border-border bg-card"
            />
            <p className="text-xs leading-5 text-muted-foreground">
              {"When the top entry jumps, the apiKey and baseUrl parameters will be appended; after closing, the top navigation will not display the infinite canvas."}
            </p>
            <p className="text-xs leading-5 text-amber-700">
              {"This entrance is for personal testing only; for long-term use, it is recommended to deploy unlimited canvas locally."}
            </p>
          </div>
        </div>

        <div className="flex justify-end">
          <Button className="h-10 rounded-xl bg-slate-950 px-5 text-white hover:bg-slate-800" onClick={() => void saveConfig()} disabled={isSavingConfig}>
            {isSavingConfig ? <LoaderCircle className="size-4 animate-spin" /> : <Save className="size-4" />}
            {"save"}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
