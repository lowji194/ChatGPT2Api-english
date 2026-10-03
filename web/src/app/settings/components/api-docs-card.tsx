"use client";

import { useEffect, useState } from "react";
import { ChevronDown, FileArchive, FileText, KeyRound, ListChecks, type LucideIcon } from "lucide-react";

import { Card, CardContent } from "@/components/ui/card";
import webConfig from "@/constants/common-env";
import { getStoredAuthSession } from "@/store/auth";

type ParamRow = [string, string, string];

type ApiDoc = {
  title: string;
  method: string;
  path: string;
  icon: LucideIcon;
  input: ParamRow[];
  output: ParamRow[];
  example: (baseUrl: string, key: string) => string;
};

const docs: ApiDoc[] = [
  {
    title: "Model list",
    method: "GET",
    path: "/v1/models",
    icon: ListChecks,
    input: [
      ["Authorization", "header", "Bearer <auth-key>。"],
    ],
    output: [
      ["data", "array", "Model list, including id, object, created, owned_by."],
    ],
    example: (baseUrl: string, key: string) => `curl ${baseUrl}/models \\
  -H "Authorization: Bearer ${key}"`,
  },
  {
    title: "Chat completion",
    method: "POST",
    path: "/v1/chat/completions",
    icon: FileText,
    input: [
      ["model", "string", "Model names, such as gpt-5-mini, can also be used in image-compatible scenarios."],
      ["messages", "array", "OpenAI compatible message array."],
      ["stream", "boolean", "Optional, whether to stream the return."],
      ["n", "number", "Optionally, image-compatible scenarios resolve to generated quantities."],
    ],
    output: [
      ["id", "string", "Response ID."],
      ["choices", "array", "OpenAI compatible choices."],
      ["usage", "object", "Optional, token usage information."],
    ],
    example: (baseUrl: string, key: string) => `curl ${baseUrl} /chat/completions \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer ${key} " \
  -d '{"model":"gpt-5-mini","messages":[{"role":"user","content":"Hello"}]}'`,
  },
  {
    title: "Responses",
    method: "POST",
    path: "/v1/responses",
    icon: FileText,
    input: [
      ["model", "string", "Model name."],
      ["input", "string | array | object", "User input, from which image generation parses the prompt words."],
      ["tools", "array", "Optional, Responses tool definition."],
      ["stream", "boolean", "Optional, whether to stream the return."],
    ],
    output: [
      ["id", "string", "Response ID."],
      ["output", "array", "Responses compatible output."],
      ["status", "string", "Response status."],
    ],
    example: (baseUrl: string, key: string) => `curl ${baseUrl} /responses \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer ${key} " \
  -d '{"model":"gpt-5-mini","input":"Generate a future city picture"}'`,
  },
  {
    title: "search",
    method: "POST",
    path: "/v1/search",
    icon: ListChecks,
    input: [
      ["prompt", "string", "Search questions or retrieve instructions."],
    ],
    output: [
      ["answer", "string", "The answer content after searching, the specific fields are subject to the returned results."],
      ["sources", "array", "Optionally, search for cited sources."],
      ["_account_email", "string", "The account email used this time."],
    ],
    example: (baseUrl: string, key: string) => `curl ${baseUrl} /search \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer ${key} " \
  -d '{"prompt":"Search for the latest usage of chatgpt2api"}'`,
  },
  {
    title: "Image generation",
    method: "POST",
    path: "/v1/images/generations",
    icon: FileArchive,
    input: [
      ["prompt", "string", "Pictures generate prompt words."],
      ["model", "string", "Optional, defaults to gpt-image-2."],
      ["n", "number", "Optional, generated quantity, currently limited to 1-4."],
      ["size", "string", "Optional, image size."],
      ["quality", "string", "Optional, default is auto."],
      ["response_format", "string", "Optional, default is b64_json."],
    ],
    output: [
      ["data", "array", "Image result list."],
      ["data[].b64_json", "string", "base64 image content."],
      ["data[].url", "string", "Returns the image URL under partial configuration."],
    ],
    example: (baseUrl: string, key: string) => `curl ${baseUrl} /images/generations \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer ${key} " \
  -d '{"model":"gpt-image-2","prompt":"A minimalist product poster","n":1}'`,
  },
  {
    title: "Picture editing",
    method: "POST",
    path: "/v1/images/edits",
    icon: FileArchive,
    input: [
      ["image", "file | file[] | URL", "Reference pictures support multipart upload and JSON image links."],
      ["prompt", "string", "Edit prompt word."],
      ["model", "string", "Optional, defaults to gpt-image-2."],
      ["n", "number", "Optional, generated quantity, currently limited to 1-4."],
      ["size", "string", "Optional, image size."],
      ["quality", "string", "Optional, default is auto."],
    ],
    output: [
      ["data", "array", "Edited image result list."],
      ["data[].b64_json", "string", "base64 image content."],
      ["data[].url", "string", "Returns the image URL under partial configuration."],
    ],
    example: (baseUrl: string, key: string) => `curl ${baseUrl} /images/edits \
  -H "Authorization: Bearer ${key} " \
  -F "model=gpt-image-2" \
  -F "prompt=Change to cyberpunk night scene" \
  -F "image=@./input.png"`,
  },
  {
    title: "Create a PPT task",
    method: "POST",
    path: "/v1/ppt/generations",
    icon: FileText,
    input: [
      ["prompt", "string", "PPT requirement description, it can be empty but it is recommended to fill in the complete topic, number of pages, style and content structure."],
      ["base64_images", "string[]", "Optional, image data URL/base64, used as PPT reference material."],
      ["client_task_id", "string", "Optional, client-side idempotent task ID; repeated submissions with the same ID will return existing tasks."],
    ],
    output: [
      ["id / taskId", "string", "Task ID for polling status."],
      ["status", "queued | running | success | error", "Task status."],
      ["kind", "ppt", "Task type."],
      ["created_at / updated_at", "string", "Task creation and update time."],
    ],
    example: (baseUrl: string, key: string) => `curl ${baseUrl} /ppt/generations \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer ${key} " \
  -d '{"prompt":"Create a quarterly business report PPT within 8 pages","base64_images":[]}'`,
  },
  {
    title: "Create PSD task",
    method: "POST",
    path: "/v1/psd/generations",
    icon: FileArchive,
    input: [
      ["prompt", "string", "PSD splitting and compositing requirements, such as preserving layers, positions, backgrounds, and footage zips."],
      ["base64_images", "string[]", "Required, at least one image data URL/base64, as a PSD split source image."],
      ["client_task_id", "string", "Optional, client idempotent task ID."],
    ],
    output: [
      ["id / taskId", "string", "Task ID for polling status."],
      ["status", "queued | running | success | error", "Task status."],
      ["kind", "psd", "Task type."],
      ["error", "string", "Returns an error message on failure."],
    ],
    example: (baseUrl: string, key: string) => `curl ${baseUrl} /psd/generations \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer ${key} " \
  -d '{"prompt":"Split the poster elements according to the original image position and synthesize them into editable PSD","base64_images":["data:image/png;base64,..."]}'`,
  },
  {
    title: "Task status query",
    method: "GET",
    path: "/v1/editable-file-tasks?ids={taskId1,taskId2}",
    icon: ListChecks,
    input: [
      ["ids", "string", "Optional, comma separated task IDs; if not passed, all editable file tasks for the current user will be returned."],
    ],
    output: [
      ["items", "array", "Task list. The result of a successful task contains primary_url and zip_url."],
      ["missing_ids", "string[]", "When querying the specified ids, return the task ID not found."],
      ["result.primary_url", "string", "Main file download address."],
      ["result.zip_url", "string", "Material zip download address."],
    ],
    example: (baseUrl: string, key: string) => `curl "${baseUrl}/editable-file-tasks?ids=<task_id>" \\
  -H "Authorization: Bearer ${key}"`,
  },
  {
    title: "Result file download",
    method: "GET",
    path: "/files/{file_path}",
    icon: FileArchive,
    input: [
      ["file_path", "string", "Returned by task result.primary_url or result.zip_url, manual splicing is usually not required."],
    ],
    output: [
      ["binary", "file", "Returns a pptx/psd/zip file stream."],
    ],
    example: (baseUrl: string, _key: string) => `curl ${baseUrl.replace(/\/v1$/, "")}/files/<file_path> -o result.zip`,
  },
];

const usableModels = ["gpt-image-2", "codex-gpt-image-2", "auto", "gpt-5", "gpt-5-1", "gpt-5-2", "gpt-5-3", "gpt-5-3-mini", "gpt-5-mini"];

function ParamTable({ rows }: { rows: ParamRow[] }) {
  return (
    <div className="overflow-hidden rounded-lg border border-border">
      <table className="w-full text-left text-xs">
        <thead className="bg-muted text-muted-foreground">
          <tr>
            <th className="px-3 py-2 font-medium">{"parameter"}</th>
            <th className="px-3 py-2 font-medium">{"type"}</th>
            <th className="px-3 py-2 font-medium">{"illustrate"}</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100 bg-card">
          {rows.map(([name, type, desc]) => (
            <tr key={name}>
              <td className="px-3 py-2 font-mono text-foreground">{name}</td>
              <td className="px-3 py-2 font-mono text-muted-foreground">{type}</td>
              <td className="px-3 py-2 text-foreground/80">{desc}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function ApiDocsCard() {
  const [authKey, setAuthKey] = useState("");
  const serviceBaseUrl = webConfig.apiUrl.replace(/\/$/, "") || (typeof window !== "undefined" ? window.location.origin : "");
  const openAIBaseUrl = `${serviceBaseUrl}/v1`;
  const displayKey = authKey || "<current-key>";

  useEffect(() => {
    let active = true;
    void getStoredAuthSession().then((session) => {
      if (active) setAuthKey(session?.key || "");
    });
    return () => {
      active = false;
    };
  }, []);

  return (
    <Card className="rounded-2xl border-border/80 bg-card/90 shadow-sm">
      <CardContent className="space-y-5 p-6">
        <div>
          <div className="flex items-center gap-2 text-base font-semibold text-foreground">
            <KeyRound className="size-5 text-muted-foreground" />
            {"Interface access instructions"}
          </div>
          <p className="mt-1 text-xs leading-6 text-muted-foreground">
            {"Third-party applications access through OpenAI compatible interfaces; the file task interface also uses the same authentication method."}
          </p>
        </div>

        <div className="grid gap-3 md:grid-cols-2">
          <div className="space-y-1 rounded-xl border border-border bg-card px-3 py-2">
            <div className="text-xs text-muted-foreground">{"Service address"}</div>
            <div className="break-all font-mono text-xs text-foreground">{serviceBaseUrl}</div>
          </div>
          <div className="space-y-1 rounded-xl border border-border bg-card px-3 py-2">
            <div className="text-xs text-muted-foreground">Base URL（OpenAI）</div>
            <div className="break-all font-mono text-xs text-foreground">{openAIBaseUrl}</div>
          </div>
          <div className="space-y-1 rounded-xl border border-border bg-card px-3 py-2">
            <div className="text-xs text-muted-foreground">API Key</div>
            <div className="break-all font-mono text-xs text-foreground">{displayKey}</div>
          </div>
          <div className="space-y-1 rounded-xl border border-border bg-card px-3 py-2">
            <div className="text-xs text-muted-foreground">{"Request header"}</div>
            <div className="break-all font-mono text-xs text-foreground">Authorization: Bearer {displayKey}</div>
          </div>
        </div>

        <div className="space-y-2">
          <div className="text-xs font-medium text-foreground/80">{"Commonly used models can also be obtained by requesting /v1/models"}</div>
          <div className="flex flex-wrap gap-2">
            {usableModels.map((model) => (
              <span key={model} className="rounded-md border border-border bg-card px-2 py-1 font-mono text-xs text-foreground/80">{model}</span>
            ))}
          </div>
        </div>

        <div className="space-y-3">
          {docs.map((item) => {
            const Icon = item.icon;
            return (
              <details key={item.path} className="group rounded-xl border border-border bg-card px-4 py-3">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-3">
                  <span className="flex min-w-0 items-center gap-3">
                    <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-foreground/80">
                      <Icon className="size-4" />
                    </span>
                    <span className="min-w-0">
                      <span className="block text-sm font-semibold text-foreground">{item.title}</span>
                      <span className="mt-1 block truncate font-mono text-xs text-muted-foreground">{item.method} {item.path}</span>
                    </span>
                  </span>
                  <ChevronDown className="size-4 shrink-0 text-muted-foreground transition group-open:rotate-180" />
                </summary>

                <div className="mt-4 grid gap-4 lg:grid-cols-2">
                  <div className="space-y-2">
                    <h3 className="text-xs font-semibold text-foreground/80">{"input parameters"}</h3>
                    <ParamTable rows={item.input} />
                  </div>
                  <div className="space-y-2">
                    <h3 className="text-xs font-semibold text-foreground/80">{"Output parameters"}</h3>
                    <ParamTable rows={item.output} />
                  </div>
                  <div className="space-y-2 lg:col-span-2">
                    <h3 className="text-xs font-semibold text-foreground/80">{"Call example"}</h3>
                    <pre className="overflow-auto whitespace-pre-wrap break-all rounded-xl bg-slate-950 px-3 py-3 text-xs leading-5 text-slate-100">{item.example(openAIBaseUrl, displayKey)}</pre>
                  </div>
                </div>
              </details>
            );
          })}
        </div>
      </CardContent>
    </Card>
  );
}
