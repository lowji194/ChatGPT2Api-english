"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUp,
  Braces,
  ExternalLink,
  Globe2,
  ImagePlus,
  LoaderCircle,
  MessageSquare,
  RotateCcw,
  Sparkles,
  X,
} from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

import { ImageWorkspace } from "@/app/image/image-workspace";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { fetchModels, type ImageModel } from "@/lib/api";
import { httpRequest } from "@/lib/request";
import { cn } from "@/lib/utils";

import {
  pretty,
  type ChatCompletionResponse,
  type ChatContentPart,
  type ChatMessage,
  type SearchResult,
} from "./types";

type PlaygroundMode = "chat" | "image" | "search";

type SelectedImage = {
  id: string;
  name: string;
  size: number;
  url: string;
};

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const DEFAULT_CHAT_MODELS = ["auto", "gpt-5-2", "gpt-5-4", "gpt-5-mini"];

function isImageOnlyModelId(id: string) {
  const lower = id.toLowerCase();
  return lower.includes("gpt-image") || lower.includes("dall-e");
}

function readImage(file: File): Promise<SelectedImage> {
  return new Promise((resolve, reject) => {
    if (!file.type.startsWith("image/")) {
      reject(new Error(`${file.name} không phải tệp hình ảnh`));
      return;
    }
    if (file.size > MAX_IMAGE_BYTES) {
      reject(new Error(`${file.name} vượt quá 10MB`));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result || "");
      if (!url.startsWith("data:image/")) {
        reject(new Error(`Không thể đọc ${file.name}`));
        return;
      }
      resolve({
        id: `${file.name}-${file.size}-${file.lastModified}-${Math.random().toString(16).slice(2)}`,
        name: file.name,
        size: file.size,
        url,
      });
    };
    reader.onerror = () => reject(reader.error || new Error(`Không thể đọc ${file.name}`));
    reader.readAsDataURL(file);
  });
}

function messageText(message: ChatMessage): string {
  if (typeof message.content === "string") {
    return message.content;
  }
  return message.content
    .filter((part): part is { type: "text"; text: string } => part.type === "text")
    .map((part) => part.text)
    .join("");
}

function messageImages(message: ChatMessage): string[] {
  if (!Array.isArray(message.content)) {
    return [];
  }
  return message.content
    .filter((part): part is { type: "image_url"; image_url: { url: string } } => part.type === "image_url")
    .map((part) => part.image_url.url);
}

const normalizeMarkdown = (text: string) =>
  text
    .replace(/\ue200url\ue202([^\ue202\ue201]*)\ue202([^\ue201]*)\ue201/g, "[$1]($2)")
    .replace(/\ue200cite\ue202[^\ue201]*\ue201/g, "")
    .replace(/\ue200[^\ue201]*\ue201/g, "")
    .replace(/\ue200[^\ue201]*$/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

const cleanUrl = (url: string) => url.replace(/[\ue200-\ue202].*$/g, "").trim();

const sourceKind = (url: string) => {
  const host = (() => {
    try {
      return new URL(url).hostname;
    } catch {
      return "";
    }
  })();
  return host.includes("github.com") ? "github" : "web";
};

function MarkdownContent({ content }: { content: string }) {
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
      components={{
        a: ({ className, ...props }) => (
          <a
            className={cn(
              "font-medium text-blue-700 underline decoration-blue-300 underline-offset-4 hover:text-blue-900 dark:text-blue-300 dark:decoration-blue-700",
              className,
            )}
            target="_blank"
            rel="noreferrer"
            {...props}
          />
        ),
        h1: ({ className, ...props }) => (
          <h1 className={cn("mt-5 mb-2.5 text-xl font-semibold tracking-tight text-foreground first:mt-0 dark:text-slate-50", className)} {...props} />
        ),
        h2: ({ className, ...props }) => (
          <h2 className={cn("mt-5 mb-2.5 border-b border-border pb-2 text-lg font-semibold tracking-tight text-foreground first:mt-0 dark:border-border/10 dark:text-slate-50", className)} {...props} />
        ),
        h3: ({ className, ...props }) => (
          <h3 className={cn("mt-4 mb-2 text-base font-semibold text-foreground dark:text-slate-100", className)} {...props} />
        ),
        p: ({ className, ...props }) => <p className={cn("my-2.5 leading-7 text-foreground dark:text-slate-200 first:mt-0 last:mb-0", className)} {...props} />,
        ul: ({ className, ...props }) => <ul className={cn("my-2.5 list-disc space-y-1.5 pl-5 leading-7 text-foreground dark:text-slate-200", className)} {...props} />,
        ol: ({ className, ...props }) => <ol className={cn("my-2.5 list-decimal space-y-1.5 pl-5 leading-7 text-foreground dark:text-slate-200", className)} {...props} />,
        blockquote: ({ className, ...props }) => (
          <blockquote className={cn("my-3 border-l-4 border-border bg-card/70 py-2 pr-4 pl-4 text-foreground/80 dark:border-border/20 dark:bg-card/[0.04] dark:text-muted-foreground", className)} {...props} />
        ),
        code: ({ className, ...props }) => (
          <code className={cn("rounded bg-muted px-1.5 py-0.5 font-mono text-[0.88em] text-foreground dark:bg-card/10 dark:text-slate-100", className)} {...props} />
        ),
        pre: ({ className, ...props }) => (
          <pre className={cn("my-3 overflow-x-auto rounded-xl border border-border bg-slate-950 p-3.5 text-xs leading-6 text-slate-50 dark:border-border/10", className)} {...props} />
        ),
        table: ({ className, ...props }) => (
          <div className="my-3 overflow-x-auto rounded-xl border border-border dark:border-border/10">
            <table className={cn("w-full border-collapse text-sm", className)} {...props} />
          </div>
        ),
        th: ({ className, ...props }) => (
          <th className={cn("border-b border-border bg-muted px-3 py-2 text-left font-semibold dark:border-border/10 dark:bg-card/10", className)} {...props} />
        ),
        td: ({ className, ...props }) => <td className={cn("border-b border-border px-3 py-2 align-top dark:border-border/10", className)} {...props} />,
      }}
    >
      {content}
    </ReactMarkdown>
  );
}

export function UnifiedPlayground({ isAdmin }: { isAdmin: boolean }) {
  const [mode, setMode] = useState<PlaygroundMode>("chat");

  // Available models from /api/models
  const [chatModels, setChatModels] = useState<string[]>(DEFAULT_CHAT_MODELS);
  const [chatModel, setChatModel] = useState("auto");
  const [customChatModel, setCustomChatModel] = useState("");
  const [useCustomChatModel, setUseCustomChatModel] = useState(false);

  // Image model state synced with ImageWorkspace
  const [imageModel, setImageModel] = useState<ImageModel>("gpt-image-2");

  // Search model / query state
  const [searchModel, setSearchModel] = useState("auto");
  const [searchPrompt, setSearchPrompt] = useState("");
  const [searchResult, setSearchResult] = useState<SearchResult | null>(null);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState("");
  const [searchElapsedMs, setSearchElapsedMs] = useState(0);
  const [searchStartedAt, setSearchStartedAt] = useState(0);

  // Chat state
  const [reasoningEffort, setReasoningEffort] = useState("");
  const [chatInput, setChatInput] = useState("");
  const [selectedImages, setSelectedImages] = useState<SelectedImage[]>([]);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [chatRaw, setChatRaw] = useState<ChatCompletionResponse | null>(null);
  const [chatLoading, setChatLoading] = useState(false);
  const [chatError, setChatError] = useState("");
  const [showJson, setShowJson] = useState(false);
  const chatScrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const paramMode = params.get("mode");
    if (paramMode === "chat" || paramMode === "image" || paramMode === "search") {
      setMode(paramMode);
    }
  }, []);

  const switchMode = useCallback((nextMode: PlaygroundMode) => {
    setMode(nextMode);
    if (typeof window !== "undefined") {
      const url = new URL(window.location.href);
      url.searchParams.set("mode", nextMode);
      window.history.replaceState({}, "", url.toString());
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void fetchModels()
      .then((res) => {
        if (cancelled) return;
        const ids = (Array.isArray(res?.data) ? res.data : [])
          .map((item) => String(item?.id || "").trim())
          .filter(Boolean);
        const nonImageIds = Array.from(new Set(["auto", ...ids.filter((id) => !isImageOnlyModelId(id))]));
        if (nonImageIds.length > 0) {
          setChatModels(nonImageIds);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (mode !== "chat" || !chatScrollRef.current) return;
    chatScrollRef.current.scrollTop = chatScrollRef.current.scrollHeight;
  }, [messages, chatLoading, mode]);

  useEffect(() => {
    if (!searchLoading || !searchStartedAt) return;
    const timer = window.setInterval(() => setSearchElapsedMs(Date.now() - searchStartedAt), 100);
    return () => window.clearInterval(timer);
  }, [searchLoading, searchStartedAt]);

  const handleImageModelStateChange = useCallback((model: ImageModel) => {
    setImageModel(model);
  }, []);

  const handleChatImagesChange = async (files: FileList | null) => {
    if (!files?.length) return;
    setChatError("");
    try {
      const images = await Promise.all(Array.from(files).map(readImage));
      setSelectedImages((current) => [...current, ...images].slice(0, 4));
    } catch (err) {
      setChatError(err instanceof Error ? err.message : String(err));
    }
  };

  const activeChatModel = useMemo(
    () => (useCustomChatModel ? customChatModel.trim() || "auto" : chatModel),
    [useCustomChatModel, customChatModel, chatModel],
  );

  const sendChat = async () => {
    const text = chatInput.trim();
    if ((!text && !selectedImages.length) || chatLoading) return;
    const content: string | ChatContentPart[] = selectedImages.length
      ? [
          ...(text ? [{ type: "text" as const, text }] : []),
          ...selectedImages.map((image) => ({ type: "image_url" as const, image_url: { url: image.url } })),
        ]
      : text;
    const nextMessages: ChatMessage[] = [...messages, { role: "user", content }];
    setMessages(nextMessages);
    setChatInput("");
    setSelectedImages([]);
    setChatLoading(true);
    setChatError("");
    try {
      const body = {
        model: activeChatModel,
        messages: nextMessages,
        ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}),
      };
      const result = await httpRequest<ChatCompletionResponse>("/v1/chat/completions", { method: "POST", body });
      setChatRaw(result);
      setMessages([...nextMessages, { role: "assistant", content: String(result.choices?.[0]?.message?.content || "") }]);
    } catch (err) {
      setChatError(err instanceof Error ? err.message : String(err));
    } finally {
      setChatLoading(false);
    }
  };

  const clearChat = () => {
    setMessages([]);
    setSelectedImages([]);
    setChatRaw(null);
    setChatError("");
  };

  const runSearch = async () => {
    const value = searchPrompt.trim();
    if (!value || searchLoading) return;
    const start = Date.now();
    setSearchStartedAt(start);
    setSearchElapsedMs(0);
    setSearchLoading(true);
    setSearchError("");
    setSearchResult(null);
    try {
      const body: Record<string, string> = { prompt: value };
      if (searchModel && searchModel !== "auto") {
        body.model = searchModel;
      }
      setSearchResult(await httpRequest<SearchResult>("/v1/search", { method: "POST", body }));
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : String(err));
    } finally {
      setSearchLoading(false);
    }
  };

  const clearSearch = () => {
    setSearchResult(null);
    setSearchError("");
    setSearchElapsedMs(0);
  };

  return (
    <div className="mx-auto flex h-[calc(100dvh-3.75rem)] w-full max-w-[1440px] flex-col overflow-hidden px-2 py-2 sm:px-5 sm:py-3">
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl border border-border/80 bg-card/95 shadow-sm">
        {/* Slim Single-Line Top Bar */}
        <header className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-border/70 bg-muted/25 px-3 sm:px-4">
          <div
            role="tablist"
            aria-label="Chế độ kiểm thử"
            className="inline-flex items-center rounded-xl border border-border/80 bg-background p-0.5 shadow-xs"
          >
            <button
              type="button"
              role="tab"
              aria-selected={mode === "chat"}
              onClick={() => switchMode("chat")}
              className={cn(
                "inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold transition-colors",
                mode === "chat"
                  ? "bg-slate-950 text-white shadow-xs dark:bg-white dark:text-slate-950"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <MessageSquare className="size-3.5" />
              <span>Hội thoại</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === "image"}
              onClick={() => switchMode("image")}
              className={cn(
                "inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold transition-colors",
                mode === "image"
                  ? "bg-slate-950 text-white shadow-xs dark:bg-white dark:text-slate-950"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <Sparkles className="size-3.5" />
              <span>Tạo ảnh</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === "search"}
              onClick={() => switchMode("search")}
              className={cn(
                "inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold transition-colors",
                mode === "search"
                  ? "bg-slate-950 text-white shadow-xs dark:bg-white dark:text-slate-950"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <Globe2 className="size-3.5" />
              <span>Tìm kiếm</span>
            </button>
          </div>

          <div className="flex items-center gap-1.5">
            {mode === "chat" ? (
              <>
                <Button
                  type="button"
                  size="sm"
                  variant={showJson ? "default" : "outline"}
                  onClick={() => setShowJson((prev) => !prev)}
                  className="h-8 rounded-lg px-2.5 text-xs"
                >
                  <Braces className="size-3.5" />
                  <span>JSON</span>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={clearChat}
                  disabled={!messages.length && !chatError}
                  className="h-8 rounded-lg px-2.5 text-xs"
                >
                  <RotateCcw className="size-3.5" />
                  <span>Làm mới</span>
                </Button>
              </>
            ) : null}

            {mode === "search" ? (
              <>
                {searchElapsedMs > 0 ? (
                  <span className="rounded-lg border border-border/70 bg-background px-2.5 py-1 font-mono text-[11px] text-muted-foreground">
                    {(searchElapsedMs / 1000).toFixed(1)}s
                  </span>
                ) : null}
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={clearSearch}
                  disabled={!searchResult && !searchError}
                  className="h-8 rounded-lg px-2.5 text-xs"
                >
                  <RotateCcw className="size-3.5" />
                  <span>Làm mới</span>
                </Button>
              </>
            ) : null}
          </div>
        </header>

        {/* Unified Viewport */}
        <div className="flex min-h-0 flex-1 overflow-hidden">
          {mode === "chat" ? (
            <div className="flex min-h-0 flex-1 overflow-hidden">
              <div className="flex min-h-0 flex-1 flex-col overflow-hidden px-3 py-3 sm:px-5">
                <div ref={chatScrollRef} className="hide-scrollbar min-h-0 flex-1 overflow-y-auto px-1 py-2 sm:px-3">
                  {messages.length ? (
                    <div className="mx-auto flex w-full max-w-4xl flex-col gap-5">
                      {messages.map((message, index) => {
                        const isUser = message.role === "user";
                        const imgs = messageImages(message);
                        const txt = messageText(message);
                        return (
                          <div key={`${message.role}-${index}`} className={cn("flex flex-col gap-1.5", isUser ? "items-end" : "items-start")}>
                            <span className="px-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                              {isUser ? "Bạn" : activeChatModel}
                            </span>
                            <div
                              className={cn(
                                "max-w-[88%] rounded-2xl px-4 py-3 text-sm sm:max-w-[80%]",
                                isUser
                                  ? "bg-slate-950 text-white dark:bg-slate-800"
                                  : "border border-border/70 bg-muted/35 text-foreground",
                              )}
                            >
                              {imgs.length ? (
                                <div className="mb-2 flex flex-wrap gap-2">
                                  {imgs.map((url, imageIndex) => (
                                    <img
                                      key={`${index}-${imageIndex}`}
                                      src={url}
                                      alt=""
                                      className="h-28 w-28 rounded-lg border border-white/15 object-cover"
                                    />
                                  ))}
                                </div>
                              ) : null}
                              {txt ? (
                                isUser ? (
                                  <div className="whitespace-pre-wrap leading-6">{txt}</div>
                                ) : (
                                  <MarkdownContent content={txt} />
                                )
                              ) : null}
                            </div>
                          </div>
                        );
                      })}
                      {chatLoading ? (
                        <div className="flex items-center gap-2 text-xs text-muted-foreground">
                          <LoaderCircle className="size-4 animate-spin" />
                          <span>Đang xử lý với {activeChatModel}...</span>
                        </div>
                      ) : null}
                    </div>
                  ) : (
                    <div className="flex h-full flex-col items-center justify-center gap-2 text-center">
                      <div className="flex size-12 items-center justify-center rounded-2xl border border-border/70 bg-muted/40 text-muted-foreground">
                        <MessageSquare className="size-5" />
                      </div>
                      <p className="text-sm font-semibold text-foreground">Bắt đầu cuộc hội thoại mới</p>
                      <p className="max-w-md text-xs text-muted-foreground">
                        Chọn model và mức suy luận ngay tại khung nhập bên dưới, hỗ trợ đính kèm hình ảnh.
                      </p>
                    </div>
                  )}
                </div>

                {/* Chat Composer — unified ChatGPT-style card matching ImageComposer */}
                <div className="mx-auto mt-2 w-full max-w-4xl shrink-0">
                  {chatError ? (
                    <div className="mb-2 rounded-xl border border-rose-200 bg-rose-50/70 px-3 py-2 text-xs text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/30 dark:text-rose-300">
                      {chatError}
                    </div>
                  ) : null}
                  {selectedImages.length ? (
                    <div className="mb-2 flex flex-wrap gap-2">
                      {selectedImages.map((image) => (
                        <div key={image.id} className="group relative overflow-hidden rounded-xl border border-border bg-card">
                          <img src={image.url} alt={image.name} className="size-16 object-cover" />
                          <button
                            type="button"
                            aria-label={`Xóa ${image.name}`}
                            onClick={() => setSelectedImages((current) => current.filter((item) => item.id !== image.id))}
                            className="absolute top-1 right-1 flex size-5 items-center justify-center rounded-full bg-slate-950/80 text-white"
                          >
                            <X className="size-3" />
                          </button>
                        </div>
                      ))}
                    </div>
                  ) : null}
                  <div className="relative rounded-[24px] border border-border bg-card shadow-[0_14px_45px_-30px_rgba(15,23,42,0.3)] sm:rounded-[28px]">
                    <Textarea
                      value={chatInput}
                      onChange={(event) => setChatInput(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" && !event.shiftKey) {
                          event.preventDefault();
                          void sendChat();
                        }
                      }}
                      placeholder="Nhập tin nhắn của bạn (Enter để gửi, Shift+Enter xuống dòng)..."
                      className="min-h-[82px] resize-none rounded-[24px] border-0 bg-transparent px-4 pt-4 pb-2 text-[15px] leading-6 text-foreground shadow-none placeholder:text-muted-foreground focus-visible:ring-0 sm:min-h-[104px] sm:rounded-[28px] sm:px-6 sm:pt-5 sm:pb-2"
                    />
                    <div className="flex flex-wrap items-center justify-between gap-2 px-3 pb-3 pt-1 sm:px-5 sm:pb-4">
                      <div className="flex flex-wrap items-center gap-2">
                        <label
                          htmlFor="unified-chat-images"
                          className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-full border border-border bg-card px-3.5 text-xs font-medium text-foreground/80 transition hover:bg-muted sm:h-10 sm:text-sm"
                        >
                          <ImagePlus className="size-3.5 sm:size-4" />
                          <span>Tải ảnh</span>
                        </label>
                        <input
                          id="unified-chat-images"
                          type="file"
                          accept="image/png,image/jpeg,image/webp,image/gif"
                          multiple
                          className="sr-only"
                          onChange={(event) => {
                            void handleChatImagesChange(event.target.files);
                            event.currentTarget.value = "";
                          }}
                        />

                        <Select
                          value={useCustomChatModel ? "__custom__" : chatModel}
                          onValueChange={(value) => {
                            if (value === "__custom__") {
                              setUseCustomChatModel(true);
                            } else {
                              setUseCustomChatModel(false);
                              setChatModel(value);
                            }
                          }}
                        >
                          <SelectTrigger
                            aria-label="Chọn model hội thoại"
                            className="h-9 w-fit min-w-[120px] rounded-full border-0 bg-muted px-3.5 text-xs font-semibold text-foreground shadow-none sm:h-10 sm:text-sm"
                          >
                            <SelectValue placeholder="Chọn model" />
                          </SelectTrigger>
                          <SelectContent>
                            {chatModels.map((item) => (
                              <SelectItem key={item} value={item}>
                                {item}
                              </SelectItem>
                            ))}
                            <SelectItem value="__custom__">Model tùy chỉnh...</SelectItem>
                          </SelectContent>
                        </Select>

                        {useCustomChatModel ? (
                          <Input
                            value={customChatModel}
                            onChange={(event) => setCustomChatModel(event.target.value)}
                            placeholder="Nhập tên model..."
                            className="h-9 w-36 rounded-full border-border bg-muted/60 px-3.5 text-xs shadow-none sm:h-10 sm:text-sm"
                          />
                        ) : null}

                        <Select
                          value={reasoningEffort || "default"}
                          onValueChange={(value) => setReasoningEffort(value === "default" ? "" : value)}
                        >
                          <SelectTrigger
                            aria-label="Mức suy luận"
                            className="h-9 w-fit min-w-[138px] rounded-full border-0 bg-muted px-3.5 text-xs font-semibold text-foreground shadow-none sm:h-10 sm:text-sm"
                          >
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="default">Suy luận: Mặc định</SelectItem>
                            <SelectItem value="low">Suy luận: Thấp</SelectItem>
                            <SelectItem value="medium">Suy luận: Trung bình</SelectItem>
                            <SelectItem value="high">Suy luận: Cao</SelectItem>
                            <SelectItem value="xhigh">Suy luận: Rất cao</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>

                      <Button
                        type="button"
                        size="icon"
                        onClick={() => void sendChat()}
                        disabled={chatLoading || (!chatInput.trim() && !selectedImages.length)}
                        className="size-9 shrink-0 rounded-full bg-slate-950 text-white hover:bg-slate-800 disabled:opacity-40 dark:bg-white dark:text-slate-950 sm:size-10"
                        aria-label="Gửi tin nhắn"
                      >
                        {chatLoading ? <LoaderCircle className="size-4 animate-spin" /> : <ArrowUp className="size-4" />}
                      </Button>
                    </div>
                  </div>
                </div>
              </div>

              {showJson ? (
                <aside className="hidden w-[360px] shrink-0 flex-col border-l border-border/70 bg-muted/20 p-3 lg:flex">
                  <div className="mb-2 flex items-center justify-between text-xs font-semibold text-muted-foreground">
                    <span>Dữ liệu JSON</span>
                    <button type="button" onClick={() => setShowJson(false)} className="rounded p-1 hover:bg-muted">
                      <X className="size-3.5" />
                    </button>
                  </div>
                  <Textarea
                    value={chatRaw ? pretty(chatRaw) : '{\n  "messages": []\n}'}
                    readOnly
                    className="min-h-0 flex-1 resize-none rounded-xl border-border/70 bg-background p-3 font-mono text-[11px] leading-5 shadow-none"
                  />
                </aside>
              ) : null}
            </div>
          ) : null}

          {mode === "image" ? (
            <div className="min-h-0 flex-1 overflow-hidden">
              <ImageWorkspace
                isAdmin={isAdmin}
                embedded
                externalModel={imageModel}
                onModelStateChange={handleImageModelStateChange}
              />
            </div>
          ) : null}

          {mode === "search" ? (
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden px-3 py-3 sm:px-5">
              <div className="hide-scrollbar min-h-0 flex-1 overflow-y-auto px-1 py-2 sm:px-3">
                {searchLoading || searchResult || searchError ? (
                  <div className="mx-auto w-full max-w-5xl space-y-5">
                    {searchError ? (
                      <div className="rounded-xl border border-rose-200 bg-rose-50/70 px-4 py-3 text-sm text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/30 dark:text-rose-300">
                        {searchError}
                      </div>
                    ) : null}

                    {searchLoading ? (
                      <div className="flex items-center gap-2.5 rounded-2xl border border-border/70 bg-muted/30 px-4 py-4 text-sm text-muted-foreground">
                        <LoaderCircle className="size-4 animate-spin" />
                        <span>Đang tìm kiếm trên web ({(searchElapsedMs / 1000).toFixed(1)}s)...</span>
                      </div>
                    ) : null}

                    {searchResult ? (
                      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_300px]">
                        <div className="min-w-0 rounded-2xl border border-border/70 bg-muted/20 p-5">
                          <div className="mb-3 flex flex-wrap items-center gap-2 border-b border-border/60 pb-2 text-xs text-muted-foreground">
                            <span>Trạng thái: <strong className="text-foreground">{searchResult.status}</strong></span>
                          </div>
                          <MarkdownContent content={normalizeMarkdown(searchResult.answer || "")} />
                        </div>

                        <div className="space-y-2.5">
                          <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                            Nguồn tham khảo ({searchResult.sources?.length || 0})
                          </div>
                          {searchResult.sources?.length ? (
                            <div className="space-y-2">
                              {searchResult.sources.map((source, idx) => {
                                const href = cleanUrl(String(source.url || ""));
                                const kind = sourceKind(href);
                                return (
                                  <a
                                    key={`${href}-${idx}`}
                                    href={href || "#"}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="block rounded-xl border border-border/70 bg-background p-3 transition hover:border-blue-300 hover:bg-muted/30"
                                  >
                                    <div className="flex items-start justify-between gap-2">
                                      <span className="line-clamp-2 text-xs font-semibold text-foreground">
                                        {source.title || href || `Nguồn #${idx + 1}`}
                                      </span>
                                      <ExternalLink className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                                    </div>
                                    {source.snippet ? (
                                      <p className="mt-1 line-clamp-2 text-[11px] leading-4 text-muted-foreground">
                                        {source.snippet}
                                      </p>
                                    ) : null}
                                    <div className="mt-1.5 flex items-center gap-1.5 text-[10px] text-muted-foreground">
                                      <span className="rounded bg-muted px-1.5 py-0.5 uppercase">{kind}</span>
                                      <span className="truncate">{href}</span>
                                    </div>
                                  </a>
                                );
                              })}
                            </div>
                          ) : (
                            <div className="rounded-xl border border-dashed border-border/70 p-4 text-xs text-muted-foreground">
                              Không có nguồn trích dẫn đi kèm.
                            </div>
                          )}
                        </div>
                      </div>
                    ) : null}
                  </div>
                ) : (
                  <div className="flex h-full flex-col items-center justify-center gap-2 text-center">
                    <div className="flex size-12 items-center justify-center rounded-2xl border border-border/70 bg-muted/40 text-muted-foreground">
                      <Globe2 className="size-5" />
                    </div>
                    <p className="text-sm font-semibold text-foreground">Tìm kiếm thông tin trên web</p>
                    <p className="max-w-md text-xs text-muted-foreground">
                      Nhập từ khóa hoặc câu hỏi ở khung bên dưới để tra cứu kèm nguồn trích dẫn.
                    </p>
                  </div>
                )}
              </div>

              {/* Search Composer — matching unified ChatGPT-style card */}
              <div className="mx-auto mt-2 w-full max-w-4xl shrink-0">
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    void runSearch();
                  }}
                  className="rounded-[24px] border border-border bg-card shadow-[0_14px_45px_-30px_rgba(15,23,42,0.3)] sm:rounded-[28px]"
                >
                  <Textarea
                    value={searchPrompt}
                    onChange={(event) => setSearchPrompt(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" && !event.shiftKey) {
                        event.preventDefault();
                        void runSearch();
                      }
                    }}
                    placeholder="Nhập nội dung bạn muốn tìm kiếm trên web..."
                    className="min-h-[82px] resize-none rounded-[24px] border-0 bg-transparent px-4 pt-4 pb-2 text-[15px] leading-6 text-foreground shadow-none placeholder:text-muted-foreground focus-visible:ring-0 sm:min-h-[104px] sm:rounded-[28px] sm:px-6 sm:pt-5 sm:pb-2"
                  />
                  <div className="flex flex-wrap items-center justify-between gap-2 px-3 pb-3 pt-1 sm:px-5 sm:pb-4">
                    <div className="flex flex-wrap items-center gap-2">
                      <Select value={searchModel} onValueChange={setSearchModel}>
                        <SelectTrigger
                          aria-label="Chọn model tìm kiếm"
                          className="h-9 w-fit min-w-[125px] rounded-full border-0 bg-muted px-3.5 text-xs font-semibold text-foreground shadow-none sm:h-10 sm:text-sm"
                        >
                          <SelectValue placeholder="Chọn model" />
                        </SelectTrigger>
                        <SelectContent>
                          {chatModels.map((item) => (
                            <SelectItem key={item} value={item}>
                              {item}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <span className="inline-flex h-9 items-center gap-1.5 rounded-full bg-muted px-3.5 text-xs font-medium text-foreground/80 sm:h-10 sm:text-sm">
                        <Globe2 className="size-3.5" />
                        <span>Tìm kiếm web</span>
                      </span>
                    </div>
                    <Button
                      type="submit"
                      size="icon"
                      disabled={searchLoading || !searchPrompt.trim()}
                      className="size-9 shrink-0 rounded-full bg-slate-950 text-white hover:bg-slate-800 disabled:opacity-40 dark:bg-white dark:text-slate-950 sm:size-10"
                      aria-label="Tìm kiếm"
                    >
                      {searchLoading ? <LoaderCircle className="size-4 animate-spin" /> : <ArrowUp className="size-4" />}
                    </Button>
                  </div>
                </form>
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
