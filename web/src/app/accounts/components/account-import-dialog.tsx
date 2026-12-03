"use client";

import { useRef, useState, type ChangeEvent } from "react";
import {
  ArrowLeft,
  Copy,
  ExternalLink,
  FileJson,
  FileText,
  Files,
  KeyRound,
  LoaderCircle,
  LogIn,
  Upload,
} from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import {
  createAccounts,
  updateCredentials,
  type Account,
  type AccountImportPayload,
} from "@/lib/api";
import { cn } from "@/lib/utils";

type ImportMethod = "menu" | "token" | "session" | "codex-auth" | "account-json" | "credentials";

type AccountImportDialogProps = {
  disabled?: boolean;
  onImported: (items: Account[]) => void;
};

type PendingAccountJsonImport = {
  tokens: string[];
  accounts: AccountImportPayload[];
  parsedAccountCount: number;
  errorCount: number;
};

const sessionUrl = "https://chatgpt.com/api/auth/session";

function splitTokens(value: string) {
  return value
    .split(/\r?\n/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function getSessionAccessToken(value: unknown) {
  const token = (value as { accessToken?: unknown })?.accessToken;
  return typeof token === "string" ? token.trim() : "";
}

function getAccountJsonAccount(value: unknown): AccountImportPayload | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const raw = value as Record<string, unknown>;
  const tokenValue = raw.access_token ?? raw.accessToken;
  const token = typeof tokenValue === "string" ? tokenValue.trim() : "";
  if (!token) {
    return null;
  }

  const payload: AccountImportPayload = {
    ...raw,
    access_token: token,
    source_type: "codex",
  };
  delete payload.accessToken;
  if (payload.type === "codex") {
    payload.export_type = "codex";
    delete payload.type;
  }
  return payload;
}

function getAccountJsonAccounts(value: unknown): AccountImportPayload[] {
  if (Array.isArray(value)) {
    return value
      .map((item) => getAccountJsonAccount(item))
      .filter((item): item is AccountImportPayload => Boolean(item));
  }

  const singleAccount = getAccountJsonAccount(value);
  if (singleAccount) {
    return [singleAccount];
  }

  if (value && typeof value === "object") {
    const raw = value as Record<string, unknown>;
    const nested = raw.accounts ?? raw.items;
    if (Array.isArray(nested)) {
      return nested
        .map((item) => getAccountJsonAccount(item))
        .filter((item): item is AccountImportPayload => Boolean(item));
    }
  }

  return [];
}

function getCodexAuthAccount(value: unknown): AccountImportPayload | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const raw = value as Record<string, unknown>;
  const tokenValue = raw.access_token ?? raw.accessToken;
  const token = typeof tokenValue === "string" ? tokenValue.trim() : "";
  if (!token) {
    return null;
  }

  const payload: AccountImportPayload = {
    ...raw,
    access_token: token,
    export_type: "codex",
    source_type: "codex",
  };
  delete payload.accessToken;
  if (payload.type === "codex") {
    delete payload.type;
  }
  return payload;
}

function readFileAsText(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
    reader.onerror = () => reject(reader.error ?? new Error(`Failed to read file: ${file.name}`));
    reader.readAsText(file);
  });
}

function MethodCard({
  title,
  description,
  icon: Icon,
  onClick,
  tone = "surface-blue",
}: {
  title: string;
  description: string;
  icon: typeof KeyRound;
  onClick: () => void;
  tone?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn("w-full rounded-xl border p-0 text-left transition hover:-translate-y-0.5 hover:shadow-md", tone)}
    >
      <Card className="rounded-xl border-0 bg-transparent shadow-none">
        <CardContent className="flex items-start gap-3 p-3.5">
          <div className="rounded-lg bg-white/70 p-2.5 text-current dark:bg-white/10">
            <Icon className="size-5" />
          </div>
          <div className="space-y-1">
            <div className="text-sm font-semibold text-foreground">{title}</div>
            <div className="text-sm leading-6 text-muted-foreground">{description}</div>
          </div>
        </CardContent>
      </Card>
    </button>
  );
}

export function AccountImportDialog({ disabled, onImported }: AccountImportDialogProps) {
  const [open, setOpen] = useState(false);
  const [method, setMethod] = useState<ImportMethod>("menu");
  const [tokenInput, setTokenInput] = useState("");
  const [credentialsInput, setCredentialsInput] = useState("");
  const [credentialsError, setCredentialsError] = useState("");
  const [sessionInput, setSessionInput] = useState("");
  const [codexAuthInput, setCodexAuthInput] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [pendingAccountJsonImport, setPendingAccountJsonImport] = useState<PendingAccountJsonImport | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);

  const txtInputRef = useRef<HTMLInputElement | null>(null);
  const accountJsonInputRef = useRef<HTMLInputElement | null>(null);

  const resetState = () => {
    setMethod("menu");
    setTokenInput("");
    setCredentialsInput("");
    setCredentialsError("");
    setSessionInput("");
    setCodexAuthInput("");
    setPendingAccountJsonImport(null);
    setConfirmOpen(false);
  };

  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen);
    if (!nextOpen) {
      resetState();
    }
  };

  const submitTokens = async (tokens: string[], successText?: string, accountPayloads: AccountImportPayload[] = []) => {
    const normalizedTokens = tokens.map((item) => item.trim()).filter(Boolean);

    if (normalizedTokens.length === 0) {
      toast.error("Vui lòng nhập ít nhất một token hợp lệ");
      return;
    }

    setIsSubmitting(true);
    try {
      const data = await createAccounts(normalizedTokens, accountPayloads);
      onImported(data.items);
      setOpen(false);
      resetState();

      if ((data.errors?.length ?? 0) > 0) {
        const firstError = data.errors?.[0]?.error;
        toast.error(
          `${successText ?? "Hoàn tất nhập tài khoản"}: thêm mới ${data.added ?? 0}, cập nhật ${data.updated ?? 0}, làm mới ${data.refreshed ?? 0}, lỗi ${data.errors?.length ?? 0}${firstError ? `. Lỗi đầu tiên: ${firstError}` : ""}`,
        );
      } else {
        toast.success(
          `${successText ?? "Hoàn tất nhập tài khoản"}: thêm mới ${data.added ?? 0}, cập nhật ${data.updated ?? 0}; thông tin tài khoản đã được làm mới`,
        );
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "Không thể nhập tài khoản";
      toast.error(message);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleImportCredentials = async () => {
    setCredentialsError("");
    if (!credentialsInput.trim()) {
      setCredentialsError("Vui lòng nhập ít nhất một tài khoản.");
      return;
    }
    setIsSubmitting(true);
    try {
      const data = await updateCredentials({ raw: credentialsInput });
      if (!data.ok || !data.updated_count) throw new Error("Chưa lưu được tài khoản.");
      onImported(data.items);
      setOpen(false);
      resetState();
      toast.success(`Đã lưu ${data.updated_count} tài khoản. Worker sẽ tự đăng nhập tài khoản chưa có refresh token Codex.`);
    } catch (error) {
      setCredentialsError(error instanceof Error ? error.message : "Không thể nhập tài khoản.");
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleImportTokenText = async () => {
    await submitTokens(splitTokens(tokenInput), "Đã xử lý Access Token");
  };

  const handleCopySessionUrl = async () => {
    try {
      await navigator.clipboard.writeText(sessionUrl);
      toast.success("Đã sao chép liên kết Session");
    } catch {
      toast.error("Không thể sao chép liên kết Session");
    }
  };

  const handleTxtSelected = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";

    if (!file) {
      return;
    }

    try {
      const content = await readFileAsText(file);
      const tokens = splitTokens(content);

      if (tokens.length === 0) {
        toast.error("Không đọc được token hợp lệ trong tệp TXT.");
        return;
      }

      setTokenInput((prev) => {
        const next = [...splitTokens(prev), ...tokens];
        return next.join("\n");
      });
      toast.success(`${tokens.length} Tokens read from ${file.name}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to read TXT file";
      toast.error(message);
    }
  };

  const handleImportSessionJson = async () => {
    if (!sessionInput.trim()) {
      toast.error("Vui lòng dán Session JSON đầy đủ");
      return;
    }

    try {
      const payload = JSON.parse(sessionInput) as unknown;
      const token = getSessionAccessToken(payload);

      if (!token) {
        toast.error("Không tìm thấy accessToken trong Session JSON");
        return;
      }

      await submitTokens([token], "Đã xử lý Session JSON");
    } catch (error) {
      const message = error instanceof Error ? error.message : "Session JSON parsing failed";
      toast.error(message);
    }
  };

  const handleImportCodexAuthJson = async () => {
    if (!codexAuthInput.trim()) {
      toast.error("Vui lòng dán JSON xác thực Codex");
      return;
    }

    try {
      const payload = JSON.parse(codexAuthInput) as unknown;
      const account = getCodexAuthAccount(payload);

      if (!account) {
        toast.error("Không tìm thấy access_token trong JSON xác thực Codex");
        return;
      }

      await submitTokens([account.access_token], "Đã xử lý JSON xác thực Codex", [account]);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Codex authentication JSON parsing failed";
      toast.error(message);
    }
  };

  const handleAccountJsonSelected = async (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";

    if (files.length === 0) {
      return;
    }

    try {
      const results = await Promise.all(
        files.map(async (file) => {
          const raw = await readFileAsText(file);
          const parsed = JSON.parse(raw) as unknown;
          const accounts = getAccountJsonAccounts(parsed);
          return {
            accounts,
          };
        }),
      );

      const accounts = results.flatMap((item) => item.accounts);
      const tokens = accounts.map((item) => item.access_token);
      const parsedAccountCount = accounts.length;
      const errorCount = results.filter((item) => item.accounts.length === 0).length;

      if (parsedAccountCount === 0) {
        toast.error("Không đọc được access_token hợp lệ trong các tệp JSON");
        return;
      }

      setPendingAccountJsonImport({
        tokens,
        accounts,
        parsedAccountCount,
        errorCount,
      });
      setConfirmOpen(true);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to read account JSON file";
      toast.error(message);
    }
  };

  const renderMethodBody = () => {
    if (method === "token") {
      const tokenCount = splitTokens(tokenInput).length;

      return (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <button
              type="button"
              onClick={() => setMethod("menu")}
              className="inline-flex items-center gap-1 text-sm text-muted-foreground transition hover:text-foreground"
            >
              <ArrowLeft className="size-4" />
              {"Quay lại cách nhập"}
            </button>
            <span className="text-xs text-muted-foreground">{"Đã nhận diện"} {tokenCount} {"Token"}</span>
          </div>
          <div className="space-y-2">
            <label className="text-sm font-medium text-foreground/80">{"Danh sách Access Token"}</label>
            <Textarea
              placeholder="Mỗi dòng một Access Token..."
              value={tokenInput}
              onChange={(event) => setTokenInput(event.target.value)}
              className="min-h-56 resize-none rounded-xl border-border"
            />
          </div>
          <div className="rounded-2xl border border-dashed border-border bg-muted p-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="space-y-1">
                <div className="text-sm font-medium text-foreground">{"Nhập từ tệp TXT"}</div>
                <div className="text-sm leading-6 text-muted-foreground">{"Hỗ trợ tệp `.txt`, mỗi dòng chứa một token."}</div>
              </div>
              <Button
                type="button"
                variant="info"
                onClick={() => txtInputRef.current?.click()}
                disabled={isSubmitting}
              >
                <FileText className="size-4" />
                {"Chọn tệp TXT"}
              </Button>
            </div>
          </div>
          <input
            ref={txtInputRef}
            type="file"
            accept=".txt,text/plain"
            className="hidden"
            onChange={(event) => void handleTxtSelected(event)}
          />
        </div>
      );
    }

    if (method === "credentials") {
      return (
        <div className="space-y-4">
          <button type="button" onClick={() => setMethod("menu")} disabled={isSubmitting}
            className="inline-flex items-center gap-1 text-sm text-muted-foreground transition hover:text-foreground">
            <ArrowLeft className="size-4" />Quay lại cách nhập
          </button>
          <div className="rounded-2xl border border-border bg-muted p-4 text-sm leading-6 text-foreground/80">
            Mỗi dòng một tài khoản theo định dạng <code>email|pass|2fa</code>. Có thể bỏ trống 2FA; nếu có, nhập khóa bí mật Base32, không nhập mã 6 chữ số.
            Worker sẽ tự đăng nhập và lấy refresh token Codex. Tài khoản mới xuất hiện trong danh sách sau khi đăng nhập thành công.
          </div>
          <div className="space-y-2">
            <label htmlFor="import-credentials" className="text-sm font-medium text-foreground/80">Danh sách tài khoản</label>
            <Textarea id="import-credentials" value={credentialsInput}
              onChange={(event) => { setCredentialsInput(event.target.value); setCredentialsError(""); }}
              placeholder="email@example.com|mật khẩu|khóa 2FA (nếu có)" autoComplete="off" spellCheck={false}
              disabled={isSubmitting} maxLength={1000000} aria-invalid={Boolean(credentialsError)}
              aria-describedby="import-credentials-feedback" className="min-h-56 resize-none rounded-xl border-border font-mono text-sm" />
            <p id="import-credentials-feedback" role={credentialsError ? "alert" : undefined}
              className={cn("text-sm", credentialsError ? "text-destructive" : "text-muted-foreground")}>
              {credentialsError || "Thông tin đăng nhập được lưu trên máy chủ để worker xử lý. Tối đa 1000 dòng mỗi lần."}
            </p>
          </div>
        </div>
      );
    }

    if (method === "session") {
      return (
        <div className="space-y-4">
          <button
            type="button"
            onClick={() => setMethod("menu")}
            className="inline-flex items-center gap-1 text-sm text-muted-foreground transition hover:text-foreground"
          >
            <ArrowLeft className="size-4" />
            {"Quay lại cách nhập"}
          </button>
          <div className="rounded-2xl border border-border bg-muted p-4 text-sm leading-6 text-foreground/80">
            {"Mở"}
            {" "}
            <a
              href={sessionUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 font-medium text-foreground underline underline-offset-4"
            >
              {sessionUrl}
              <ExternalLink className="size-3.5" />
            </a>
            {", copy the complete JSON returned by the page, and the system will automatically extract the `accessToken` import."}
          </div>
          <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm leading-6 text-amber-900">
            <div className="font-medium">{"Cảnh báo rủi ro"}</div>
            <div>
              {"Không nên dùng tài khoản cá nhân quan trọng. Hãy cân nhắc rủi ro khóa tài khoản trước khi nhập."}
            </div>
          </div>
          <div className="space-y-2">
            <label className="text-sm font-medium text-foreground/80">Session JSON</label>
            <Textarea
              placeholder='Paste the complete JSON, e.g. the object containing "accessToken"...'
              value={sessionInput}
              onChange={(event) => setSessionInput(event.target.value)}
              className="min-h-56 resize-none rounded-xl border-border font-mono text-xs"
            />
          </div>
        </div>
      );
    }

    if (method === "account-json") {
      return (
        <div className="space-y-4">
          <button
            type="button"
            onClick={() => setMethod("menu")}
            className="inline-flex items-center gap-1 text-sm text-muted-foreground transition hover:text-foreground"
          >
            <ArrowLeft className="size-4" />
            {"Quay lại cách nhập"}
          </button>
          <div className="rounded-2xl border border-dashed border-border bg-muted p-5">
            <div className="space-y-2">
              <div className="text-sm font-medium text-foreground">{"Chọn tệp JSON tài khoản"}</div>
              <div className="text-sm leading-6 text-muted-foreground">
                {"Hỗ trợ một tài khoản hoặc mảng tài khoản xuất từ hệ thống, đồng thời tương thích JSON CPA. Hệ thống tự lấy `access_token` hoặc `accessToken`."}
              </div>
            </div>
            <Button
              type="button"
              className="mt-4 rounded-xl bg-slate-950 text-white hover:bg-slate-800"
              onClick={() => accountJsonInputRef.current?.click()}
              disabled={isSubmitting}
            >
              <Files className="size-4" />
              {"Chọn tệp JSON"}
            </Button>
          </div>
          <input
            ref={accountJsonInputRef}
            type="file"
            accept=".json,application/json"
            multiple
            className="hidden"
            onChange={(event) => void handleAccountJsonSelected(event)}
          />
          {pendingAccountJsonImport ? (
            <div className="rounded-2xl border border-border bg-card p-4 text-sm leading-6 text-foreground/80">
              {"Lần đọc gần nhất"} {pendingAccountJsonImport.parsedAccountCount} {"Token"}
              {pendingAccountJsonImport.errorCount > 0 ? `, and ${pendingAccountJsonImport.errorCount} files were not extracted successfully.` : ""}。
            </div>
          ) : null}
        </div>
      );
    }

    if (method === "codex-auth") {
      return (
        <div className="space-y-4">
          <button
            type="button"
            onClick={() => setMethod("menu")}
            className="inline-flex items-center gap-1 text-sm text-muted-foreground transition hover:text-foreground"
          >
            <ArrowLeft className="size-4" />
            {"Quay lại cách nhập"}
          </button>
          <div className="space-y-2">
            <label className="text-sm font-medium text-foreground/80">{"JSON xác thực Codex"}</label>
            <Textarea
              placeholder='Paste the Codex authentication JSON containing "access_token", "refresh_token", "id_token"...'
              value={codexAuthInput}
              onChange={(event) => setCodexAuthInput(event.target.value)}
              className="min-h-64 resize-none rounded-xl border-border font-mono text-xs"
            />
          </div>
        </div>
      );
    }

    return (
      <div className="import-method-grid grid gap-3 sm:grid-cols-2">
        <MethodCard title="Nhập Email | Mật khẩu | 2FA"
          description="Tự đăng nhập và lấy refresh token Codex."
          icon={LogIn} tone="surface-blue" onClick={() => setMethod("credentials")} />
        <MethodCard
          title="Nhập Access Token"
          description="Dán token hoặc chọn tệp TXT."
          icon={KeyRound}
          tone="surface-green"
          onClick={() => setMethod("token")}
        />
        <MethodCard
          title="Nhập Session JSON"
          description="Tự lấy accessToken từ Session JSON."
          icon={FileJson}
          tone="surface-violet"
          onClick={() => setMethod("session")}
        />
        <MethodCard
          title="Nhập JSON xác thực Codex"
          description="Nhập tệp xác thực Codex."
          icon={FileJson}
          tone="surface-cyan"
          onClick={() => setMethod("codex-auth")}
        />
        <MethodCard
          title="Nhập tệp JSON tài khoản"
          description="Nhập JSON tài khoản."
          icon={Files}
          tone="surface-amber"
          onClick={() => setMethod("account-json")}
        />
      </div>
    );
  };

  const footerDisabled = disabled || isSubmitting;

  return (
    <>
      <Dialog open={open} onOpenChange={handleOpenChange}>
        <Button
          variant="success"
          className="h-9 px-3.5"
          onClick={() => setOpen(true)}
          disabled={disabled}
        >
          <Upload className="size-4" />
          Import
        </Button>
        <DialogContent showCloseButton={false} className="w-[min(96vw,920px)] max-h-[88dvh] overflow-y-auto rounded-xl p-5 sm:p-6">
          <DialogHeader className="gap-2">
            <DialogTitle>
              {method === "menu"
                ? "Thêm hoặc cập nhật tài khoản"
                : method === "credentials"
                  ? "Nhập Email | Mật khẩu | 2FA"
                : method === "token"
                  ? "Nhập Access Token"
                  : method === "session"
                    ? "Nhập Session JSON"
                    : method === "codex-auth"
                      ? "Nhập JSON xác thực Codex"
                      : "Import account JSON"}
            </DialogTitle>
            <DialogDescription className="text-sm leading-6">
              {method === "menu"
                ? "Choose an import method. After the import is successful, the email address, type and quota will be automatically pulled."
                : method === "credentials"
                  ? "Lưu tài khoản vào hàng đợi đăng nhập tự động của worker."
                : method === "token"
                  ? "Supports manual pasting or importing from TXT files, one Token per line."
                  : method === "session"
                    ? "Paste the complete Session JSON and the system will automatically extract the accessToken."
                    : method === "codex-auth"
                      ? "Paste the Codex authentication JSON and the system will import it according to the codex source."
                      : "Supports reading the single account object or all account arrays exported by this project, and confirms the quantity before submission."}
            </DialogDescription>
          </DialogHeader>

          {renderMethodBody()}

          <DialogFooter className="pt-2">
            {method === "codex-auth" ? (
              <div className="flex flex-wrap items-center gap-2 sm:mr-auto">
                <Button
                  type="button"
                  variant="info"
                  className="h-10"
                  onClick={() => window.open(sessionUrl, "_blank", "noopener,noreferrer")}
                >
                  <ExternalLink className="size-4" />
                  {"Mở trang Session"}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  className="h-10"
                  onClick={() => void handleCopySessionUrl()}
                >
                  <Copy className="size-4" />
                  {"Sao chép liên kết"}
                </Button>
              </div>
            ) : null}
            <Button
              variant="secondary"
              className="h-10 rounded-xl bg-muted px-5 text-foreground/80 hover:bg-muted"
              onClick={() => handleOpenChange(false)}
              disabled={footerDisabled}
            >
              {"Hủy"}
            </Button>
            {method === "credentials" ? (
              <Button variant="success" className="h-10 px-5" onClick={() => void handleImportCredentials()}
                disabled={footerDisabled || !credentialsInput.trim()}>
                {isSubmitting ? <LoaderCircle className="size-4 animate-spin" /> : <Upload className="size-4" />}
                Lưu và chờ đăng nhập
              </Button>
            ) : null}
            {method === "token" ? (
              <Button
                variant="success"
                className="h-10 px-5"
                onClick={() => void handleImportTokenText()}
                disabled={footerDisabled}
              >
                {isSubmitting ? <LoaderCircle className="size-4 animate-spin" /> : null}
                {"Nhập token"}
              </Button>
            ) : null}
            {method === "session" ? (
              <Button
                variant="violet"
                className="h-10 px-5"
                onClick={() => void handleImportSessionJson()}
                disabled={footerDisabled}
              >
                {isSubmitting ? <LoaderCircle className="size-4 animate-spin" /> : null}
                {"Nhập JSON"}
              </Button>
            ) : null}
            {method === "codex-auth" ? (
              <Button
                variant="info"
                className="h-10 px-5"
                onClick={() => void handleImportCodexAuthJson()}
                disabled={footerDisabled}
              >
                {isSubmitting ? <LoaderCircle className="size-4 animate-spin" /> : null}
                {"Nhập JSON"}
              </Button>
            ) : null}
            {method === "account-json" ? (
              <Button
                variant="warning"
                className={cn(
                  "h-10 px-5",
                  !pendingAccountJsonImport ? "hidden" : "",
                )}
                onClick={() => setConfirmOpen(true)}
                disabled={footerDisabled || !pendingAccountJsonImport}
              >
                {"Xem xác nhận nhập"}
              </Button>
            ) : null}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <DialogContent className="rounded-2xl p-6">
          <DialogHeader className="gap-2">
            <DialogTitle>{"Xác nhận nhập token tài khoản"}</DialogTitle>
            <DialogDescription className="text-sm leading-6">
              {pendingAccountJsonImport
                ? `Confirm that ${pendingAccountJsonImport.parsedAccountCount} Tokens have been recognized. Do you want to confirm the import?`
                : "No importable Token has been read yet."}
              {pendingAccountJsonImport?.errorCount
                ? `, and ${pendingAccountJsonImport.errorCount} files were not extracted successfully.`
                : "。"}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="pt-2">
            <Button
              variant="secondary"
              className="h-10 rounded-xl bg-muted px-5 text-foreground/80 hover:bg-muted"
              onClick={() => setConfirmOpen(false)}
              disabled={isSubmitting}
            >
              {"Quay lại"}
            </Button>
            <Button
              variant="success"
              className="h-10 px-5"
              onClick={() =>
                void submitTokens(
                  pendingAccountJsonImport?.tokens ?? [],
                  "Account JSON import completed",
                  pendingAccountJsonImport?.accounts ?? [],
                )
              }
              disabled={isSubmitting || !pendingAccountJsonImport}
            >
              {isSubmitting ? <LoaderCircle className="size-4 animate-spin" /> : null}
              {"Xác nhận nhập"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
