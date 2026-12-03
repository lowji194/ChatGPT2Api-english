"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { ComponentProps } from "react";
import {
  Ban,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  CircleOff,
  Copy,
  Download,
  Eye,
  EyeOff,
  KeyRound,
  Link2,
  LoaderCircle,
  LogIn,
  Network,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
  UserRound,
} from "lucide-react";
import { toast } from "sonner";

import { PageHeader } from "@/components/app/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  deleteAccounts,
  exportErrorCredentials,
  fetchAccountTrash,
  type TrashAccount,
  fetchAccounts,
  fetchModels,
  fetchRefreshProgress,
  fetchReLoginProgress,
  reLoginAccounts,
  refreshAccounts,
  testProxy,
  updateAccount,
  updateCredentials,
  type Account,
  type AccountRefreshResponse,
  type AccountStatus,
  type Model,
  type RefreshProgressResponse,
} from "@/lib/api";
import { useAuthGuard } from "@/lib/use-auth-guard";
import { cn } from "@/lib/utils";

import { AccountImportDialog } from "./components/account-import-dialog";

const accountStatusOptions: { label: string; value: AccountStatus | "all" }[] = [
  { label: "Tất cả trạng thái", value: "all" },
  { label: "Active", value: "正常" },
  { label: "Limited", value: "限流" },
  { label: "Error", value: "异常" },
  { label: "Disabled", value: "禁用" },
];

const accountStatusLabels: Record<AccountStatus, string> = {
  正常: "Active",
  限流: "Limited",
  异常: "Error",
  禁用: "Disabled",
};

const statusMeta: Record<
  AccountStatus,
  {
    icon: typeof CheckCircle2;
    badge: ComponentProps<typeof Badge>["variant"];
  }
> = {
  正常: { icon: CheckCircle2, badge: "success" },
  限流: { icon: CircleAlert, badge: "warning" },
  异常: { icon: CircleOff, badge: "danger" },
  禁用: { icon: Ban, badge: "secondary" },
};

const metricCards = [
  { key: "total", label: "Tổng tài khoản", color: "text-foreground", icon: UserRound },
  { key: "active", label: "Đang hoạt động", color: "text-emerald-600", icon: CheckCircle2 },
  { key: "limited", label: "Hết hạn mức", color: "text-orange-500", icon: CircleAlert },
  { key: "abnormal", label: "Cần xử lý", color: "text-rose-500", icon: CircleOff },
  { key: "disabled", label: "Đã tắt", color: "text-muted-foreground", icon: Ban },
  { key: "quota", label: "Tổng hạn mức", color: "text-blue-500", icon: RefreshCw },
] as const;

function formatCompact(value: number) {
  if (value >= 1000) {
    return `${(value / 1000).toFixed(1)}k`;
  }
  return String(value);
}

function formatQuota(account: Account) {
  return String(Math.max(0, account.quota));
}

function formatRestoreAt(value?: string | null) {
  if (!value) {
    return { absolute: "—", relative: "" };
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return { absolute: value, relative: "" };
  }

  const diffMs = Math.max(0, date.getTime() - Date.now());
  const totalHours = Math.ceil(diffMs / (1000 * 60 * 60));
  const days = Math.floor(totalHours / 24);
  const hours = totalHours % 24;
  const parts = [days > 0 ? `${days} ngày` : "", hours > 0 ? `${hours} giờ` : ""].filter(Boolean).join(" ");
  const relative = diffMs > 0 ? `${parts || "Dưới 1 giờ"} còn lại` : "Đã đến giờ khôi phục";

  const pad = (num: number) => String(num).padStart(2, "0");
  const absolute = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;

  return { absolute, relative };
}

function formatAccountAge(account: Account) {
  const addedAt = account.added_at || account.created_at;
  if (!addedAt) {
    return { added: "—", usable: "Chưa có mốc thời gian" };
  }

  // Backend legacy timestamps are UTC but were stored without a timezone suffix.
  const normalizedAddedAt = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(addedAt)
    ? `${addedAt.replace(" ", "T")}Z`
    : addedAt;
  const addedDate = new Date(normalizedAddedAt);
  if (Number.isNaN(addedDate.getTime())) {
    return { added: addedAt, usable: account.is_mature ? "Đã sẵn sàng" : "Đang ngâm" };
  }

  const formatter = new Intl.DateTimeFormat("vi-VN", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
  const usableDate = account.usable_at ? new Date(account.usable_at) : null;
  const usable = account.is_mature
    ? "Đã sẵn sàng"
    : usableDate && !Number.isNaN(usableDate.getTime())
      ? `Dùng từ ${formatter.format(usableDate)}`
      : "Đang ngâm";

  return { added: formatter.format(addedDate), usable };
}

function formatQuotaSummary(accounts: Account[]) {
  const availableAccounts = accounts.filter((account) => account.status === "正常");
  return formatCompact(availableAccounts.reduce((sum, account) => sum + Math.max(0, account.quota), 0));
}

function maskToken(token?: string) {
  if (!token) return "—";
  if (token.length <= 18) return token;
  return `${token.slice(0, 16)}...${token.slice(-8)}`;
}

function downloadTokens(accounts: Account[]) {
  const content = `${accounts.map((account) => account.access_token).join("\n")}\n`;
  const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `accounts-${Date.now()}.txt`;
  link.click();
  URL.revokeObjectURL(url);
}

function displayAccountType(account: Account) {
  return account.type || "Free";
}

function displayAccountSource(account: Account) {
  const source = String(account.source_type || "").trim().toLowerCase();
  if (!source) {
    return "web";
  }
  if (source === "web") {
    return "web";
  }
  return source;
}

function displayProxyIp(account: Account) {
  const raw = String(account.proxy || "").trim();
  if (!raw) return "Trực tiếp";

  try {
    const normalized = raw.includes("://") ? raw : `socks5://${raw}`;
    const url = new URL(normalized);
    return url.hostname || "Trực tiếp";
  } catch {
    const withoutCredentials = raw.includes("@") ? raw.slice(raw.lastIndexOf("@") + 1) : raw;
    return withoutCredentials.replace(/^\[/, "").split("]")[0].split(":")[0] || "Trực tiếp";
  }
}

function accountTypeClass(account: Account) {
  const type = displayAccountType(account).toLowerCase();
  if (type.includes("team") || type.includes("business")) {
    return "border-violet-200 bg-violet-50 text-violet-700 dark:border-violet-800 dark:bg-violet-950/55 dark:text-violet-300";
  }
  if (type.includes("plus") || type.includes("pro")) {
    return "border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-800 dark:bg-sky-950/55 dark:text-sky-300";
  }
  return "border-slate-200 bg-slate-100 text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200";
}

function accountSourceClass(account: Account) {
  const source = displayAccountSource(account);
  if (source === "codex") {
    return "border-fuchsia-200 bg-fuchsia-50 text-fuchsia-700 dark:border-fuchsia-800 dark:bg-fuchsia-950/55 dark:text-fuchsia-300";
  }
  if (source.includes("oauth")) {
    return "border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-800 dark:bg-amber-950/55 dark:text-amber-300";
  }
  return "border-cyan-200 bg-cyan-50 text-cyan-700 dark:border-cyan-800 dark:bg-cyan-950/55 dark:text-cyan-300";
}

const statusTabClass: Record<AccountStatus | "all", string> = {
  all: "border-slate-900 bg-slate-950 text-white dark:border-white dark:bg-white dark:text-slate-950",
  正常: "border-emerald-500 bg-emerald-500 text-white dark:border-emerald-400 dark:bg-emerald-400 dark:text-emerald-950",
  限流: "border-amber-500 bg-amber-500 text-amber-950 dark:border-amber-400 dark:bg-amber-400 dark:text-amber-950",
  异常: "border-rose-500 bg-rose-500 text-white dark:border-rose-400 dark:bg-rose-400 dark:text-rose-950",
  禁用: "border-slate-500 bg-slate-500 text-white dark:border-slate-400 dark:bg-slate-400 dark:text-slate-950",
};

const statusSoftClass: Record<AccountStatus | "all", string> = {
  all: "border-slate-300 bg-slate-100 text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200",
  正常: "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/55 dark:text-emerald-300",
  限流: "border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-800 dark:bg-amber-950/55 dark:text-amber-300",
  异常: "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-800 dark:bg-rose-950/55 dark:text-rose-300",
  禁用: "border-slate-300 bg-slate-100 text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300",
};

function typeFilterClass(type: string) {
  if (type === "all") return statusSoftClass.all;
  return accountTypeClass({ type } as Account);
}

function AccountsPageContent() {
  const didLoadRef = useRef(false);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [availableModels, setAvailableModels] = useState<Model[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const [typeFilter, setTypeFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState<AccountStatus | "all">("all");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState("50");
  const [profileAccount, setProfileAccount] = useState<Account | null>(null);
  const [showPassword, setShowPassword] = useState(false);
  const [showTwoFactorSecret, setShowTwoFactorSecret] = useState(false);
  const [editProxy, setEditProxy] = useState("");
  const [editPassword, setEditPassword] = useState("");
  const [editTwoFactorSecret, setEditTwoFactorSecret] = useState("");
  const [credentialsDialogOpen, setCredentialsDialogOpen] = useState(false);
  const [credentialsRaw, setCredentialsRaw] = useState("");
  const [isUpdatingCreds, setIsUpdatingCreds] = useState(false);
  const [isTestingProxy, setIsTestingProxy] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [isLoadingModels, setIsLoadingModels] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [refreshingTokens, setRefreshingTokens] = useState<Set<string>>(new Set());
  const [isDeleting, setIsDeleting] = useState(false);
  const [isExportingErrors, setIsExportingErrors] = useState(false);
  const [trashOpen, setTrashOpen] = useState(false);
  const [trashItems, setTrashItems] = useState<TrashAccount[]>([]);
  const [trashLoading, setTrashLoading] = useState(false);
  const loadTrash = async () => {
    setTrashOpen(true);
    setTrashLoading(true);
    try {
      setTrashItems((await fetchAccountTrash()).items);
    } catch (error) {
      setTrashItems([]);
      toast.error(error instanceof Error ? error.message : "Không thể tải thùng rác");
    } finally {
      setTrashLoading(false);
    }
  };
  const [isUpdating, setIsUpdating] = useState(false);
  const [isRelogining, setIsRelogining] = useState(false);
  const [progress, setProgress] = useState<{
    visible: boolean;
    current: number;
    total: number;
    message: string;
    email: string;
  }>({
    visible: false,
    current: 0,
    total: 0,
    message: "",
    email: "",
  });
  const progressRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const [refreshSummary, setRefreshSummary] = useState<Record<string, number | string> | null>(null);

  const loadAccounts = async (silent = false) => {
    if (!silent) {
      setIsLoading(true);
    }
    try {
      const data = await fetchAccounts();
      setAccounts(data.items);
      setSelectedIds((prev) => prev.filter((id) => data.items.some((item) => item.access_token === id)));
    } catch (error) {
      const message = error instanceof Error ? error.message : "Không thể tải danh sách tài khoản";
      toast.error(message);
    } finally {
      if (!silent) {
        setIsLoading(false);
      }
    }
  };

  const loadModels = async () => {
    setIsLoadingModels(true);
    try {
      const data = await fetchModels();
      setAvailableModels(Array.isArray(data.data) ? data.data : []);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Không thể tải danh sách model";
      toast.error(message);
    } finally {
      setIsLoadingModels(false);
    }
  };

  useEffect(() => {
    if (didLoadRef.current) {
      return;
    }
    didLoadRef.current = true;
    void loadAccounts();
    void loadModels();

    // 清理进度条定时器
    return () => {
      if (progressRef.current) clearInterval(progressRef.current);
    };
  }, []);

  const filteredAccounts = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    return accounts.filter((account) => {
      const searchMatched =
        normalizedQuery.length === 0 || (account.email ?? "").toLowerCase().includes(normalizedQuery);
      const typeMatched = typeFilter === "all" || displayAccountType(account) === typeFilter;
      const statusMatched = statusFilter === "all" || account.status === statusFilter;
      return searchMatched && typeMatched && statusMatched;
    });
  }, [accounts, query, statusFilter, typeFilter]);

  const pageCount = Math.max(1, Math.ceil(filteredAccounts.length / Number(pageSize)));
  const safePage = Math.min(page, pageCount);
  const startIndex = (safePage - 1) * Number(pageSize);
  const currentRows = filteredAccounts.slice(startIndex, startIndex + Number(pageSize));
  const allCurrentSelected =
    currentRows.length > 0 && currentRows.every((row) => selectedIds.includes(row.access_token));

  const summary = useMemo(() => {
    const total = accounts.length;
    const active = accounts.filter((item) => item.status === "正常").length;
    const limited = accounts.filter((item) => item.status === "限流").length;
    const abnormal = accounts.filter((item) => item.status === "异常").length;
    const disabled = accounts.filter((item) => item.status === "禁用").length;
    const quota = formatQuotaSummary(accounts);

    return { total, active, limited, abnormal, disabled, quota };
  }, [accounts]);

  const accountTypeOptions = useMemo(
    () => [
      { label: "Tất cả loại", value: "all" },
      ...Array.from(new Set(accounts.map(displayAccountType))).map((type) => ({ label: type, value: type })),
    ],
    [accounts],
  );

  const selectedTokens = useMemo(() => {
    const selectedSet = new Set(selectedIds);
    return accounts.filter((item) => selectedSet.has(item.access_token)).map((item) => item.access_token);
  }, [accounts, selectedIds]);

  const paginationItems = useMemo(() => {
    const items: (number | "...")[] = [];
    const start = Math.max(1, safePage - 1);
    const end = Math.min(pageCount, safePage + 1);

    if (start > 1) items.push(1);
    if (start > 2) items.push("...");
    for (let current = start; current <= end; current += 1) items.push(current);
    if (end < pageCount - 1) items.push("...");
    if (end < pageCount) items.push(pageCount);

    return items;
  }, [pageCount, safePage]);

  const handleDeleteTokens = async (tokens: string[]) => {
    if (tokens.length === 0) {
      toast.error("Vui lòng chọn tài khoản cần xóa");
      return;
    }

    setIsDeleting(true);
    try {
      const data = await deleteAccounts(tokens);
      setAccounts(data.items);
      setSelectedIds((prev) => prev.filter((id) => data.items.some((item) => item.access_token === id)));
      toast.success(`Delete ${data.removed ?? 0} accounts`);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to delete account";
      toast.error(message);
    } finally {
      setIsDeleting(false);
    }
  };

  const handleRefreshAccounts = async (accessTokens: string[]) => {
    if (accessTokens.length === 0) {
      toast.error("Không có tài khoản nào cần làm mới");
      return;
    }

    if (accessTokens.length === 1) {
      setRefreshingTokens((prev) => new Set([...prev, accessTokens[0]]));
      try {
        const { progress_id } = await refreshAccounts(accessTokens);
        // 单账号：轮询等待完成
        await pollRefreshProgress(progress_id, (progress) => {
          if (progress.done && progress.result) {
            setAccounts(progress.result.items);
            setSelectedIds((prev) => prev.filter((id) => progress.result!.items.some((item) => item.access_token === id)));
          }
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to refresh account";
        toast.error(message);
      } finally {
        setRefreshingTokens((prev) => {
          const next = new Set(prev);
          next.delete(accessTokens[0]);
          return next;
        });
      }
      return;
    }

    setIsRefreshing(true);

    // 计算非选中账号的基数（统计卡片联动用）
    const selectedTokenSet = new Set(accessTokens);
    const baseAccountsList = accounts.filter((a) => !selectedTokenSet.has(a.access_token));
    const baseActive = baseAccountsList.filter((a) => a.status === "正常").length;
    const baseLimited = baseAccountsList.filter((a) => a.status === "限流").length;
    const baseAbnormal = baseAccountsList.filter((a) => a.status === "异常").length;
    const baseDisabled = baseAccountsList.filter((a) => a.status === "禁用").length;
    const baseNormalAccounts = baseAccountsList.filter((a) => a.status === "正常");
    const baseQuotaNum = baseNormalAccounts.reduce((s, a) => s + Math.max(0, a.quota), 0);

    // 显示进度条（只显示当前任务，不含分类统计）
    const total = accessTokens.length;
    setProgress({
      visible: true,
      current: 0,
      total,
      message: "Refreshing account information...",
      email: "",
    });

    try {
      const { progress_id } = await refreshAccounts(accessTokens);

      // 轮询进度到完成
      const data = await new Promise<AccountRefreshResponse>((resolve, reject) => {
        const pollTimer = setInterval(async () => {
          try {
            const p = await fetchRefreshProgress(progress_id);
            if (p.done) {
              clearInterval(pollTimer);
              if (p.error) {
                reject(new Error(p.error));
                return;
              }
              if (!p.result) {
                reject(new Error("Refresh result is empty"));
                return;
              }
              // 更新最终进度显示
              setProgress((prev) => ({
                ...prev,
                current: prev.total,
                message: "Refresh completed",
              }));
              // 清除联动统计
              setRefreshSummary(null);
              resolve(p.result);
            } else {
              // 实时更新进度
              setProgress((prev) => ({
                ...prev,
                current: p.processed,
              }));
              // 实时更新统计卡片：基数 + 已刷新的累加结果
              const runningActive = baseActive + ((p.status_counts?.["正常"]) ?? 0);
              const runningLimited = baseLimited + ((p.status_counts?.["限流"]) ?? 0);
              const runningAbnormal = baseAbnormal + ((p.status_counts?.["异常"]) ?? 0);
              const runningDisabled = baseDisabled + ((p.status_counts?.["禁用"]) ?? 0);
              setRefreshSummary({
                total: accounts.length,
                active: runningActive,
                limited: runningLimited,
                abnormal: runningAbnormal,
                disabled: runningDisabled,
                quota: formatCompact(baseQuotaNum + (p.total_quota ?? 0)),
              });
            }
          } catch (err) {
            clearInterval(pollTimer);
            reject(err);
          }
        }, 300);
      });

      // 刷新完成，更新数据
      setAccounts(data.items);
      setSelectedIds((prev) => prev.filter((id) => data.items.some((item) => item.access_token === id)));

      const relogined = data.relogined ?? 0;

      // 显示重新登录进度
      if (relogined > 0) {
        setProgress({
          visible: true,
          current: 0,
          total: relogined,
          message: `Attempting to remove abnormal status from ${relogined} accounts`,
          email: "",
        });
        // 模拟重新登录进度
        let reCount = 0;
        await new Promise<void>((resolve) => {
          const timer = setInterval(() => {
            reCount += 1;
            if (reCount >= relogined) {
              clearInterval(timer);
              setProgress({
                visible: true,
                current: relogined,
                total: relogined,
                message: "Exception removal completed",
                email: "",
              });
              setTimeout(() => setProgress({ visible: false, current: 0, total: 0, message: "", email: "" }), 800);
              resolve();
            } else {
              setProgress((prev) => ({ ...prev, current: reCount }));
            }
          }, 150);
          setTimeout(resolve, 2000);
        });
      } else {
        setProgress({
          visible: true,
          current: total,
          total,
          message: "Refresh completed",
          email: "",
        });
        setTimeout(() => setProgress({ visible: false, current: 0, total: 0, message: "", email: "" }), 800);
      }

      if ((data.errors ?? []).length > 0) {
        const firstError = data.errors?.[0]?.error;
        toast.error(
          `Refreshed ${data.refreshed} accounts; ${(data.errors ?? []).length} failed${firstError ? `, first error: ${firstError}` : ""}`,
        );
      } else {
        toast.success(`Refreshed ${data.refreshed} accounts${relogined > 0 ? `; ${relogined} accounts were queued for re-login` : ""}`);
      }
    } catch (error) {
      setProgress({ visible: false, current: 0, total: 0, message: "", email: "" });
      setRefreshSummary(null);
      const message = error instanceof Error ? error.message : "Failed to refresh account";
      toast.error(message);
    } finally {
      setIsRefreshing(false);
    }
  };

  const pollRefreshProgress = async (
    progressId: string,
    onUpdate: (p: RefreshProgressResponse) => void,
  ): Promise<void> => {
    return new Promise<void>((resolve, reject) => {
      const timer = setInterval(async () => {
        try {
          const p = await fetchRefreshProgress(progressId);
          if (p.done) {
            clearInterval(timer);
            if (p.error) {
              reject(new Error(p.error));
            } else {
              onUpdate(p);
              resolve();
            }
          }
        } catch (err) {
          clearInterval(timer);
          reject(err);
        }
      }, 500);
    });
  };

  const handleReLogin = async (accessTokens: string[]) => {
    if (accessTokens.length === 0) {
      toast.error("Vui lòng chọn tài khoản cần khôi phục");
      return;
    }

    // 只处理异常账号，过滤非异常账号
    const abnormalTokens = accessTokens.filter((token) => {
      const account = accounts.find((a) => a.access_token === token);
      return account?.status === "异常";
    });

    if (abnormalTokens.length === 0) {
      toast.error("Các tài khoản đã chọn không có tài khoản lỗi.");
      return;
    }

    if (abnormalTokens.length < accessTokens.length) {
      toast.info(`Filtered ${accessTokens.length - abnormalTokens.length} non-abnormal accounts`);
    }

    setIsRelogining(true);

    // 计算非选中账号的基数（统计卡片联动用）
    const selectedTokenSet = new Set(abnormalTokens);
    const baseAccountsList = accounts.filter((a) => !selectedTokenSet.has(a.access_token));
    const baseActive = baseAccountsList.filter((a) => a.status === "正常").length;
    const baseLimited = baseAccountsList.filter((a) => a.status === "限流").length;
    const baseAbnormal = baseAccountsList.filter((a) => a.status === "异常").length;
    const baseDisabled = baseAccountsList.filter((a) => a.status === "禁用").length;

    // 显示进度条（真实进度）
    const total = abnormalTokens.length;
    setProgress({ visible: true, current: 0, total, message: "Trying to recover abnormal account...", email: "" });

    try {
      const { progress_id } = await reLoginAccounts(abnormalTokens);

      // 轮询进度到完成
      await new Promise<void>((resolve, reject) => {
        const pollTimer = setInterval(async () => {
          try {
            const p = await fetchReLoginProgress(progress_id);
            if (p.done) {
              clearInterval(pollTimer);
              if (p.error) {
                reject(new Error(p.error));
                return;
              }
              setProgress((prev) => ({ ...prev, current: prev.total, message: "Recovery process completed" }));
              setRefreshSummary(null);
              resolve();
            } else {
              // 实时更新进度
              const results = p.results ?? [];
              // 找到最新一条有错误的结果
              const lastErrorResult = [...results].reverse().find((r) => r.error);
              const emailHint = lastErrorResult
                ? `Failure: ${lastErrorResult.token} ${lastErrorResult.error ?? ""}`
                : `Processed ${p.processed} / ${p.total}`;
              setProgress((prev) => ({
                ...prev,
                current: p.processed,
                email: emailHint,
                message: "Trying to recover abnormal account...",
              }));

              // 实时更新统计卡片：基数 + 已处理的恢复结果
              let runningActive = baseActive;
              let runningAbnormal = baseAbnormal;
              let runningDisabled = baseDisabled;
              for (const r of results) {
                if (r.status === "成功") {
                  runningActive += 1;
                  runningAbnormal -= 1;
                } else if (r.status === "禁用") {
                  runningDisabled += 1;
                  runningAbnormal -= 1;
                }
                // "异常"或"跳过"：保持异常状态不变
              }
              setRefreshSummary({
                total: accounts.length,
                active: runningActive,
                limited: baseLimited,
                abnormal: runningAbnormal,
                disabled: runningDisabled,
                quota: summary.quota,
              });
            }
          } catch (err) {
            clearInterval(pollTimer);
            reject(err);
          }
        }, 300);
      });

      // 等待后台线程完成，再拉取最新数据
      await new Promise<void>((resolve) => setTimeout(resolve, 500));
      try {
        const freshData = await fetchAccounts();
        setAccounts(freshData.items);
        setSelectedIds((prev) => prev.filter((id) => freshData.items.some((item) => item.access_token === id)));
      } catch { /* 静默失败 */ }

      setProgress({
        visible: true,
        current: total,
        total,
        message: "Recovery completed",
        email: "",
      });
      setTimeout(() => setProgress({ visible: false, current: 0, total: 0, message: "", email: "" }), 800);

      toast.success(`The recovery process has been completed`);
    } catch (error) {
      setProgress({ visible: false, current: 0, total: 0, message: "", email: "" });
      setRefreshSummary(null);
      const message = error instanceof Error ? error.message : "Re-login failed";
      toast.error(message);
    } finally {
      setIsRelogining(false);
    }
  };

  const openProfileDialog = (account: Account) => {
    setProfileAccount(account);
    setEditProxy(account.proxy ?? "");
    setEditPassword(account.password ?? "");
    setEditTwoFactorSecret(account.two_factor_secret ?? "");
    setShowPassword(false);
    setShowTwoFactorSecret(false);
  };

  const handleCopyValue = async (text: string, label: string) => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      toast.success(`Đã sao chép ${label}`);
    } catch {
      toast.error(`Không thể sao chép ${label}`);
    }
  };

  const handleTestAccountProxy = async () => {
    const candidate = editProxy.trim();
    if (!candidate) {
      toast.error("Vui lòng nhập địa chỉ proxy trước");
      return;
    }
    setIsTestingProxy(true);
    try {
      const data = await testProxy(candidate);
      data.result.ok
        ? toast.success(`Proxy available (${data.result.latency_ms} ms, HTTP ${data.result.status})`)
        : toast.error(`Proxy unavailable: ${data.result.error ?? "Lỗi không xác định"}`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Kiểm tra proxy thất bại");
    } finally {
      setIsTestingProxy(false);
    }
  };

  const handleUpdateAccount = async () => {
    if (!profileAccount) {
      return;
    }

    setIsUpdating(true);
    try {
      const data = await updateAccount(profileAccount.access_token, {
        proxy: editProxy.trim(),
        password: editPassword.trim(),
        two_factor_secret: editTwoFactorSecret.trim(),
      });
      setAccounts(data.items);
      setSelectedIds((prev) => prev.filter((id) => data.items.some((item) => item.access_token === id)));
      setProfileAccount(null);
      toast.success("Đã cập nhật thông tin tài khoản");
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to update account";
      toast.error(message);
    } finally {
      setIsUpdating(false);
    }
  };

  const handleBatchUpdateCredentials = async () => {
    const raw = credentialsRaw.trim();
    if (!raw) {
      toast.error("Vui lòng nhập danh sách email|pass|2fa");
      return;
    }
    setIsUpdatingCreds(true);
    try {
      const data = await updateCredentials({ raw });
      setAccounts(data.items);
      setCredentialsDialogOpen(false);
      setCredentialsRaw("");
      toast.success(data.message || `Đã cập nhật ${data.updated_count} tài khoản thành công!`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Cập nhật credentials thất bại");
    } finally {
      setIsUpdatingCreds(false);
    }
  };

  const handleExportErrorCredentials = async () => {
    setIsExportingErrors(true);
    try {
      const data = await exportErrorCredentials();
      setAccounts(data.items);
      setSelectedIds((prev) => prev.filter((id) => data.items.some((item) => item.access_token === id)));
      if (data.content) {
        const url = URL.createObjectURL(new Blob([data.content], { type: "text/plain;charset=utf-8" }));
        const link = document.createElement("a");
        try {
          link.href = url;
          link.download = `tai-khoan-loi-${Date.now()}.txt`;
          link.click();
        } finally {
          URL.revokeObjectURL(url);
        }
      }
      toast.success(`Đã xuất ${data.exported_count} tài khoản; chuyển ${data.trashed_count ?? data.removed_count} tài khoản vào thùng rác (7 ngày).`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Không thể xuất tài khoản lỗi");
    } finally {
      setIsExportingErrors(false);
    }
  };
  const toggleSelectAll = (checked: boolean) => {
    if (checked) {
      setSelectedIds((prev) => Array.from(new Set([...prev, ...currentRows.map((item) => item.access_token)])));
      return;
    }
    setSelectedIds((prev) => prev.filter((id) => !currentRows.some((row) => row.access_token === id)));
  };

  return (
    <>
      <PageHeader
        eyebrow="Hạ tầng"
        title="Kho tài khoản"
        description="Tài khoản, hạn mức và trạng thái."
        actions={
          <>
          <Button
            variant="info"
            className="h-9 px-3.5"
            onClick={() => void loadAccounts()}
            disabled={isLoading || isRefreshing || isDeleting || isExportingErrors}
          >
            <RefreshCw className={cn("size-4", isLoading ? "animate-spin" : "")} />
            Làm mới
          </Button>
          <Button
            variant="violet"
            className="h-9 px-3.5"
            onClick={() => void handleRefreshAccounts(accounts.map((item) => item.access_token))}
            disabled={isLoading || isRefreshing || isDeleting || isExportingErrors || accounts.length === 0}
          >
            <RefreshCw className={cn("size-4", isRefreshing ? "animate-spin" : "")} />
            Đồng bộ
          </Button>
          <AccountImportDialog
            disabled={isLoading || isRefreshing || isDeleting || isExportingErrors}
            onImported={(items) => {
              setAccounts(items);
              setSelectedIds([]);
              setPage(1);
            }}
          />
          <Button
            variant="outline"
            className="h-9 px-3.5 border-border bg-card text-foreground/80 hover:bg-muted"
            onClick={() => setCredentialsDialogOpen(true)}
            disabled={isLoading || isRefreshing || isDeleting || isExportingErrors}
          >
            <KeyRound className="size-4 text-emerald-600 dark:text-emerald-400" />
            Cập nhật email|pass|2fa
          </Button>
          <Button
            variant="warning"
            className="h-9 px-3.5"
            onClick={() => void handleExportErrorCredentials()}
            disabled={isLoading || isRefreshing || isDeleting || isRelogining || isExportingErrors || !accounts.some((account) => account.status === "异常")}
            title="Xuất tài khoản lỗi và chuyển vào thùng rác 7 ngày; đăng nhập lại để khôi phục."
          >
            {isExportingErrors ? <LoaderCircle className="size-4 animate-spin" /> : <Download className="size-4" />}
            {isExportingErrors ? "Đang xuất tài khoản lỗi..." : "Xuất tài khoản lỗi"}
          </Button>
          <Button variant="outline" className="h-9 px-3.5" onClick={() => void loadTrash()}>
            <Trash2 className="size-4" /> Thùng rác
          </Button>
          <Button
            variant="warning"
            className="h-9 px-3.5"
            onClick={() => downloadTokens(accounts)}
            disabled={accounts.length === 0}
          >
            <Download className="size-4" />
            Xuất token
          </Button>
          </>
        }
      />

      <Dialog open={trashOpen} onOpenChange={setTrashOpen}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Thùng rác tài khoản ({trashItems.length})</DialogTitle>
            <DialogDescription>
              Tài khoản lỗi được giữ 7 ngày. Đăng nhập lại đúng tài khoản để khôi phục ngày thêm ban đầu. Hết hạn sẽ tự động xóa.
            </DialogDescription>
          </DialogHeader>
          <div className="max-h-[60vh] overflow-auto space-y-2">
            {trashLoading ? <p className="text-sm text-muted-foreground">Đang tải...</p> :
              trashItems.length === 0 ? <p className="text-sm text-muted-foreground">Thùng rác trống.</p> :
              trashItems.map((item, index) => (
                <div key={index} className="rounded-lg border p-3 text-sm">
                  <p className="break-all font-medium">{item.email || "Tài khoản không có email"}</p>
                  <p className="text-muted-foreground">Ngày thêm: {item.added_at || "—"}</p>
                  <p className="text-muted-foreground">Tự xóa: {item.expires_at ? new Date(item.expires_at).toLocaleString("vi-VN") : "—"}</p>
                </div>
              ))}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => void loadTrash()} disabled={trashLoading}>Làm mới</Button>
            <Button onClick={() => setTrashOpen(false)}>Đóng</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 进度条 */}
      {progress.visible && (
        <div className="overflow-hidden rounded-2xl border border-border bg-card/90 shadow-sm">
          <div className="px-4 py-3">
            <div className="flex items-center justify-between text-sm">
              <span className="text-foreground/80">
                {progress.message}
                {progress.email && <span className="ml-1 font-medium text-foreground/80">{progress.email}</span>}
              </span>
              <span className="font-medium text-foreground/80">
                {progress.current}/{progress.total}
              </span>
            </div>
            <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-muted">
              <div
                className="h-full rounded-full bg-gradient-to-r from-amber-400 to-orange-500 transition-all duration-300 ease-out"
                style={{ width: `${progress.total > 0 ? (progress.current / progress.total) * 100 : 0}%` }}
              />
            </div>
          </div>
        </div>
      )}

      <Dialog open={Boolean(profileAccount)} onOpenChange={(open) => (!open ? setProfileAccount(null) : null)}>
        <DialogContent showCloseButton={false} className="max-h-[92vh] w-[95vw] overflow-y-auto rounded-2xl p-6 sm:max-w-4xl">
          <DialogHeader className="gap-1.5">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <DialogTitle>{"Chi tiết profile & Tài khoản"}</DialogTitle>
                {profileAccount && (
                  <Badge variant={statusMeta[profileAccount.status]?.badge || "secondary"} className="rounded-md">
                    {accountStatusLabels[profileAccount.status] || profileAccount.status}
                  </Badge>
                )}
              </div>
            </div>
            <DialogDescription className="text-sm leading-6">
              Thông tin xác thực đăng nhập, hạn mức sử dụng, thời hạn session và profile GPM của tài khoản.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-5">
            {/* 1. THÔNG TIN TÀI KHOẢN & XÁC THỰC */}
            <section className="rounded-xl border border-emerald-200/70 bg-emerald-50/30 p-4 dark:border-emerald-900/50 dark:bg-emerald-950/15" aria-labelledby="account-info-title">
              <div className="mb-3 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <KeyRound className="size-4 text-emerald-600 dark:text-emerald-400" />
                  <h3 id="account-info-title" className="text-sm font-semibold text-emerald-950 dark:text-emerald-100">
                    Thông tin tài khoản & Xác thực
                  </h3>
                </div>
                <Badge variant="outline" className="rounded-md border-emerald-300 bg-white/80 font-mono text-xs text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300">
                  {profileAccount?.source_type || "codex"}
                </Badge>
              </div>

              <dl className="grid gap-3.5 text-sm sm:grid-cols-2">
                {/* Email */}
                <div className="sm:col-span-2">
                  <dt className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">Email đăng nhập</dt>
                  <dd className="mt-1 flex items-center justify-between gap-2 rounded-lg border border-sky-200/80 bg-white px-3 py-2 text-xs font-medium text-sky-950 dark:border-sky-800/60 dark:bg-slate-900 dark:text-sky-100">
                    <span className="font-mono text-sm">{profileAccount?.email || "—"}</span>
                    {profileAccount?.email && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-7 px-2 text-muted-foreground hover:text-foreground"
                        onClick={() => void handleCopyValue(profileAccount.email!, "Email")}
                        title="Sao chép Email"
                      >
                        <Copy className="size-3.5" />
                      </Button>
                    )}
                  </dd>
                </div>

                {/* Mật khẩu */}
                <div>
                  <dt className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">Mật khẩu</dt>
                  <dd className="mt-1 flex items-center justify-between gap-1 rounded-lg border border-amber-200/80 bg-amber-50/40 px-2.5 py-1 text-xs text-amber-950 dark:border-amber-800/60 dark:bg-amber-950/25 dark:text-amber-100">
                    <Input
                      type="text"
                      value={editPassword}
                      onChange={(e) => setEditPassword(e.target.value)}
                      placeholder="Chưa có mật khẩu"
                      className="h-8 border-0 bg-transparent px-1 font-mono text-xs font-medium text-amber-950 focus-visible:ring-0 dark:text-amber-100"
                    />
                    <div className="flex items-center">
                      {editPassword && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="h-7 w-7 p-0 text-muted-foreground hover:text-foreground"
                          onClick={() => void handleCopyValue(editPassword, "Mật khẩu")}
                          title="Sao chép Mật khẩu"
                        >
                          <Copy className="size-3.5" />
                        </Button>
                      )}
                    </div>
                  </dd>
                </div>

                {/* Mã 2FA Secret */}
                <div>
                  <dt className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">Khóa bảo mật 2FA (TOTP)</dt>
                  <dd className="mt-1 flex items-center justify-between gap-1 rounded-lg border border-violet-200/80 bg-violet-50/40 px-2.5 py-1 text-xs text-violet-950 dark:border-violet-800/60 dark:bg-violet-950/25 dark:text-violet-100">
                    <Input
                      type="text"
                      value={editTwoFactorSecret}
                      onChange={(e) => setEditTwoFactorSecret(e.target.value.replace(/\s+/g, ""))}
                      placeholder="Chưa có khóa 2FA"
                      className="h-8 border-0 bg-transparent px-1 font-mono text-xs font-medium text-violet-950 focus-visible:ring-0 dark:text-violet-100"
                    />
                    <div className="flex items-center">
                      {editTwoFactorSecret && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="h-7 w-7 p-0 text-muted-foreground hover:text-foreground"
                          onClick={() => void handleCopyValue(editTwoFactorSecret, "Khóa 2FA Secret")}
                          title="Sao chép Khóa 2FA Secret"
                        >
                          <Copy className="size-3.5" />
                        </Button>
                      )}
                    </div>
                  </dd>
                </div>

                {/* Gói cước & Plan */}
                <div>
                  <dt className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">Gói tài khoản (Plan)</dt>
                  <dd className="mt-1 inline-block rounded-md bg-slate-100 px-2.5 py-1 font-mono text-xs font-semibold uppercase text-slate-800 dark:bg-slate-800 dark:text-slate-200">
                    {profileAccount?.account?.planType || profileAccount?.type || "free"}
                  </dd>
                </div>

                {/* Hạn ngạch (Quota) */}
                <div>
                  <dt className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">Hạn ngạch còn lại</dt>
                  <dd className="mt-1 inline-block rounded-md bg-emerald-100/80 px-2.5 py-1 font-mono text-xs font-semibold text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300">
                    {profileAccount?.quota ?? 0} lượt
                  </dd>
                </div>

                {/* Khôi phục hạn ngạch */}
                <div>
                  <dt className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">Khôi phục hạn ngạch lúc</dt>
                  <dd className="mt-1 text-xs font-medium text-indigo-700 dark:text-indigo-300">
                    {profileAccount?.restore_at ? new Date(profileAccount.restore_at).toLocaleString("vi-VN") : "—"}
                  </dd>
                </div>

                {/* Hết hạn Session */}
                <div>
                  <dt className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">Hết hạn Session</dt>
                  <dd className="mt-1 text-xs font-medium text-indigo-700 dark:text-indigo-300">
                    {profileAccount?.expires ? new Date(profileAccount.expires).toLocaleString("vi-VN") : "—"}
                  </dd>
                </div>

                {/* Lần dùng cuối */}
                <div>
                  <dt className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">Lần sử dụng gần nhất</dt>
                  <dd className="mt-1 text-xs font-medium text-slate-700 dark:text-slate-300">
                    {profileAccount?.last_used_at ? new Date(profileAccount.last_used_at).toLocaleString("vi-VN") : "Chưa gọi API"}
                  </dd>
                </div>

                {/* Thống kê gọi API */}
                <div>
                  <dt className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">Thống kê gọi API</dt>
                  <dd className="mt-1 text-xs text-foreground">
                    <span className="font-semibold text-emerald-600">✓ {profileAccount?.success ?? 0}</span> thành công /{" "}
                    <span className="font-semibold text-rose-500">✗ {profileAccount?.fail ?? 0}</span> thất bại
                  </dd>
                </div>

                {/* Cảnh báo lỗi gần nhất nếu có */}
                {profileAccount?.last_refresh_error && (
                  <div className="sm:col-span-2 rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-700 dark:text-rose-300">
                    <div className="font-semibold">Lỗi gần nhất:</div>
                    <div className="mt-1 break-all font-mono">{profileAccount.last_refresh_error}</div>
                    {profileAccount.last_refresh_error_at && (
                      <div className="mt-1 text-[11px] opacity-80">
                        Thời điểm: {new Date(profileAccount.last_refresh_error_at).toLocaleString("vi-VN")}
                      </div>
                    )}
                  </div>
                )}
              </dl>
            </section>

            {/* 2. CẤU HÌNH PROXY */}
            <div>
              <h3 className="text-sm font-semibold text-foreground">Proxy tài khoản</h3>
              <p className="mt-1 text-xs leading-5 text-muted-foreground">Proxy riêng được lưu theo từng tài khoản và tự động đồng bộ.</p>
            </div>
            <div className="space-y-2">
              <label className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">Proxy riêng của tài khoản</label>
              <div className="flex flex-col gap-2 sm:flex-row">
                <Input
                  value={editProxy}
                  onChange={(event) => setEditProxy(event.target.value)}
                  placeholder="Để trống để dùng proxy toàn hệ thống, ví dụ http://127.0.0.1:7890"
                  className="h-11 rounded-xl border-blue-200/80 bg-blue-50/30 font-mono text-xs text-blue-950 dark:border-blue-800/60 dark:bg-blue-950/20 dark:text-blue-100"
                />
                <Button
                  variant="outline"
                  className="h-11 rounded-xl border-border bg-card px-4 text-foreground/80 sm:w-28"
                  onClick={() => void handleTestAccountProxy()}
                  disabled={isTestingProxy}
                >
                  {isTestingProxy ? <LoaderCircle className="size-4 animate-spin" /> : <Link2 className="size-4" />}
                  {"Kiểm tra"}
                </Button>
              </div>
            </div>

            {/* 3. PROFILE GPM & BROWSER FINGERPRINT */}
            <section className="rounded-xl border border-indigo-200/70 bg-indigo-50/30 p-4 dark:border-indigo-900/50 dark:bg-indigo-950/15" aria-labelledby="browser-profile-title">
              <div className="mb-3 flex items-center justify-between gap-3">
                <h3 id="browser-profile-title" className="text-sm font-semibold text-indigo-950 dark:text-indigo-100">Profile GPM & Browser fingerprint</h3>
                <Badge variant={profileAccount?.gpm_profile_name ? "success" : "secondary"} className="rounded-md">
                  {profileAccount?.gpm_profile_name ? "Đã đồng bộ GPM" : "Chưa tạo profile GPM"}
                </Badge>
              </div>
              <dl className="grid gap-3.5 text-sm sm:grid-cols-2">
                <div>
                  <dt className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">Tên Profile GPM</dt>
                  <dd className="mt-1 rounded-lg border border-indigo-200/80 bg-white px-3 py-2 font-mono text-xs font-semibold text-indigo-800 dark:border-indigo-800/60 dark:bg-slate-900 dark:text-indigo-200">
                    {profileAccount?.gpm_profile_name || "Chưa có (trống)"}
                  </dd>
                </div>
                <div>
                  <dt className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">GPM Profile ID</dt>
                  <dd className="mt-1 break-all rounded-lg border border-indigo-200/80 bg-white px-3 py-2 font-mono text-xs text-slate-700 dark:border-indigo-800/60 dark:bg-slate-900 dark:text-slate-300">
                    {profileAccount?.gpm_profile_id || "—"}
                  </dd>
                </div>
                <div className="sm:col-span-2">
                  <dt className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">User-Agent (Antidetect GPM)</dt>
                  <dd className="mt-1 break-all rounded-lg border border-border bg-white px-3 py-2 font-mono text-xs leading-5 text-slate-800 dark:bg-slate-900 dark:text-slate-200">
                    {profileAccount?.fp?.["user-agent"] || "Chưa có dữ liệu (sẽ cập nhật khi tạo/đăng nhập GPM)"}
                  </dd>
                </div>
                <div>
                  <dt className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">Nền tảng</dt>
                  <dd className="mt-1 break-all font-mono text-xs font-medium text-cyan-700 dark:text-cyan-300">{profileAccount?.fp?.["sec-ch-ua-platform"] || "—"}</dd>
                </div>
                <div>
                  <dt className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">OAI Device ID</dt>
                  <dd className="mt-1 break-all font-mono text-xs text-slate-700 dark:text-slate-300">{profileAccount?.fp?.["oai-device-id"] || "—"}</dd>
                </div>
                <div className="sm:col-span-2">
                  <dt className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">Client Hints</dt>
                  <dd className="mt-1 break-all rounded-lg border border-border bg-white px-3 py-2 font-mono text-xs leading-5 text-slate-700 dark:bg-slate-900 dark:text-slate-300">
                    {profileAccount?.fp?.["sec-ch-ua"] || "—"}
                  </dd>
                </div>
              </dl>
            </section>
          </div>

          <DialogFooter className="pt-2">
            <Button
              variant="secondary"
              className="h-10 rounded-xl bg-muted px-5 text-foreground/80 hover:bg-muted"
              onClick={() => setProfileAccount(null)}
              disabled={isUpdating}
            >
              {"Đóng"}
            </Button>
            <Button
              className="h-10 rounded-xl bg-slate-950 px-5 text-white hover:bg-slate-800"
              onClick={() => void handleUpdateAccount()}
              disabled={isUpdating}
            >
              {isUpdating ? <LoaderCircle className="size-4 animate-spin" /> : null}
              {"Lưu thay đổi"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={credentialsDialogOpen} onOpenChange={setCredentialsDialogOpen}>
        <DialogContent className="rounded-2xl sm:max-w-xl">
          <DialogHeader>
            <div className="flex items-center gap-2">
              <KeyRound className="size-5 text-emerald-600 dark:text-emerald-400" />
              <DialogTitle>Cập nhật Email | Mật khẩu | 2FA</DialogTitle>
            </div>
            <DialogDescription className="text-xs text-muted-foreground">
              Nhập hoặc dán danh sách tài khoản theo định dạng <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-foreground">email|pass|2fa</code> (mỗi tài khoản 1 dòng). Hệ thống sẽ tự động đối chiếu email và lưu vào kho credentials.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <textarea
              className="h-64 w-full rounded-xl border border-border bg-muted/40 p-3 font-mono text-xs leading-relaxed text-foreground placeholder:text-muted-foreground/60 focus:border-primary focus:outline-none"
              placeholder={`user1@hotmail.com|MatKhau@123|JBSWY3DPEHPK3PXP\nuser2@hotmail.com|PassWord@456|CTUPR4OQUYQ77J6V`}
              value={credentialsRaw}
              onChange={(e) => setCredentialsRaw(e.target.value)}
            />
          </div>
          <DialogFooter className="gap-2 sm:gap-0">
            <Button
              variant="secondary"
              className="h-10 rounded-xl bg-muted px-4"
              onClick={() => setCredentialsDialogOpen(false)}
              disabled={isUpdatingCreds}
            >
              Hủy
            </Button>
            <Button
              className="h-10 rounded-xl bg-slate-950 px-5 text-white hover:bg-slate-800"
              onClick={() => void handleBatchUpdateCredentials()}
              disabled={isUpdatingCreds || !credentialsRaw.trim()}
            >
              {isUpdatingCreds ? <LoaderCircle className="size-4 animate-spin" /> : <KeyRound className="size-4" />}
              Xác nhận cập nhật
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <section className="overflow-hidden rounded-lg border border-border bg-card shadow-sm">
        <div className="grid grid-cols-2 divide-x divide-y divide-border sm:grid-cols-3 xl:grid-cols-6 xl:divide-y-0">
          {metricCards.map((item) => {
            const Icon = item.icon;
            const value = (refreshSummary ?? summary)[item.key];
            return (
              <div key={item.key} className="min-w-0 p-3.5">
                  <div className="mb-1.5 flex items-start justify-between gap-2">
                    <span className="text-xs font-medium text-muted-foreground">{item.label}</span>
                    <Icon className="size-4 text-muted-foreground" />
                  </div>
                  <div className={cn("text-xl font-semibold tracking-tight", item.color)}>
                    <span className={typeof value === "number" ? "" : "text-[1.1rem]"}>
                      {typeof value === "number" ? formatCompact(value) : value}
                    </span>
                  </div>
              </div>
            );
          })}
        </div>
        <div className="border-t border-border bg-muted/35 px-3.5 py-3">
            <div className="mb-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
              Model khả dụng
              <span className="ml-1 text-muted-foreground">({availableModels.length})</span>
            </div>
            <div className="flex flex-wrap gap-2">
              {availableModels.length > 0 ? (
                availableModels.map((model) => (
                  <button
                    key={model.id}
                    type="button"
                    className="inline-flex items-center rounded-md border border-border bg-card px-2 py-1 text-xs font-medium text-foreground transition-colors hover:border-primary/40 hover:text-primary"
                    onClick={() => {
                      void navigator.clipboard.writeText(model.id);
                      toast.success("Đã sao chép tên model");
                    }}
                    title={`Nhấn để sao chép ${model.id}`}
                  >
                    <img
                      src="/openai.svg"
                      alt=""
                      aria-hidden="true"
                      className="mr-1.5 size-3.5 shrink-0"
                    />
                    {model.id}
                  </button>
                ))
              ) : isLoadingModels ? (
                <span className="text-sm text-muted-foreground">{"Đang tải danh sách model..."}</span>
              ) : (
                <span className="text-sm text-muted-foreground">Chưa có model khả dụng</span>
              )}
            </div>
        </div>
      </section>

      <section className="space-y-3">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex items-center gap-3">
            <h2 className="text-lg font-semibold tracking-tight">{"Danh sách tài khoản"}</h2>
            <Badge variant="secondary" className="rounded-lg bg-muted px-2 py-0.5 text-foreground/80">
              {filteredAccounts.length}
            </Badge>
          </div>

          <div className="flex flex-col gap-2 lg:flex-row lg:items-center">
            <div className="relative min-w-[260px]">
              <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setPage(1);
                }}
                placeholder="Tìm theo email tài khoản"
                className="h-10 rounded-xl border-border bg-card/85 pl-10"
              />
            </div>
            <Select
              value={typeFilter}
              onValueChange={(value) => {
                setTypeFilter(value);
                setPage(1);
              }}
            >
              <SelectTrigger className={cn("h-10 w-full rounded-xl font-semibold lg:w-[150px]", typeFilterClass(typeFilter))}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {accountTypeOptions.map((option) => (
                  <SelectItem key={option.value} value={option.value} className={cn("my-0.5 font-semibold", typeFilterClass(option.value))}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select
              value={statusFilter}
              onValueChange={(value) => {
                setStatusFilter(value as AccountStatus | "all");
                setPage(1);
              }}
            >
              <SelectTrigger className={cn("h-10 w-full rounded-xl font-semibold lg:w-[150px]", statusSoftClass[statusFilter])}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {accountStatusOptions.map((option) => (
                  <SelectItem key={option.value} value={option.value} className={cn("my-0.5 font-semibold", statusSoftClass[option.value])}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        <div className="flex flex-wrap gap-1.5 rounded-xl border border-border bg-card p-1.5">
          {[
            { value: "all" as const, label: "Tất cả", count: summary.total },
            { value: "正常" as const, label: "Active", count: summary.active },
            { value: "限流" as const, label: "Limited", count: summary.limited },
            { value: "异常" as const, label: "Error", count: summary.abnormal },
            { value: "禁用" as const, label: "Disabled", count: summary.disabled },
          ].map((item) => (
            <button
              key={item.value}
              type="button"
              onClick={() => { setStatusFilter(item.value); setPage(1); }}
              className={cn(
                "inline-flex h-8 items-center gap-1.5 rounded-lg border border-transparent px-2.5 text-xs font-semibold transition-colors",
                statusFilter === item.value
                  ? cn(statusTabClass[item.value], "shadow-sm")
                  : cn(statusSoftClass[item.value], "hover:brightness-95 dark:hover:brightness-110"),
              )}
            >
              {item.label}<span className={cn("rounded-md px-1.5 py-0.5 text-xs", statusFilter === item.value ? "bg-white/15 dark:bg-slate-950/10" : "bg-muted")}>{item.count}</span>
            </button>
          ))}
        </div>

        {isLoading && accounts.length === 0 ? (
          <Card className="rounded-xl border-border bg-card">
            <CardContent className="flex flex-col items-center justify-center gap-2 px-5 py-10 text-center">
              <div className="rounded-xl bg-muted p-3 text-muted-foreground">
                <LoaderCircle className="size-5 animate-spin" />
              </div>
              <div className="space-y-1">
                <p className="text-sm font-medium text-foreground/80">{"Đang tải tài khoản"}</p>
                <p className="text-sm text-muted-foreground">{"Đang đồng bộ danh sách và trạng thái từ máy chủ."}</p>
              </div>
            </CardContent>
          </Card>
        ) : null}

        <Card
          className={cn(
            "overflow-hidden rounded-xl border-border bg-card",
            isLoading && accounts.length === 0 ? "hidden" : "",
          )}
        >
          <CardContent className="space-y-0 p-0">
            <div className="flex flex-col gap-2 border-b border-border px-3 py-2 lg:flex-row lg:items-center lg:justify-between">
              <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
                <Button
                  variant="ghost"
                  className="h-8 rounded-lg px-3 text-muted-foreground hover:bg-muted"
                  onClick={() => void handleRefreshAccounts(selectedTokens)}
                  disabled={selectedTokens.length === 0 || isRefreshing}
                >
                  {isRefreshing ? <LoaderCircle className="size-4 animate-spin" /> : <RefreshCw className="size-4" />}
                  Làm mới đã chọn
                </Button>
                <Button
                  variant="ghost"
                  className="h-8 rounded-lg px-3 text-amber-600 hover:bg-amber-50 hover:text-amber-700"
                  onClick={() => void handleReLogin(selectedTokens)}
                  disabled={selectedTokens.length === 0 || isRelogining}
                  title="Thử đăng nhập lại các tài khoản lỗi đã chọn"
                >
                  {isRelogining ? <LoaderCircle className="size-4 animate-spin" /> : <LogIn className="size-4" />}
                  Khôi phục đăng nhập
                </Button>
                <Button
                  variant="ghost"
                  className="h-8 rounded-lg px-3 text-rose-500 hover:bg-rose-50 hover:text-rose-600"
                  onClick={() => void handleDeleteTokens(selectedTokens)}
                  disabled={selectedTokens.length === 0 || isDeleting}
                  title="Xóa các tài khoản đã chọn"
                >
                  {isDeleting ? <LoaderCircle className="size-4 animate-spin" /> : <Trash2 className="size-4" />}
                  Xóa đã chọn
                </Button>
                {selectedIds.length > 0 ? (
                  <span className="rounded-lg bg-muted px-2.5 py-1 text-xs font-medium text-foreground/80">
                    Đã chọn {selectedIds.length}
                  </span>
                ) : null}
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full min-w-[1160px] table-fixed text-left text-[13px]">
                <thead className="border-b border-border bg-muted/50 text-[11px] font-semibold tracking-[0.08em] text-muted-foreground uppercase">
                  <tr>
                    <th className="w-11 px-3 py-3">
                      <Checkbox
                        checked={allCurrentSelected}
                        onCheckedChange={(checked) => toggleSelectAll(Boolean(checked))}
                      />
                    </th>
                    <th className="w-[320px] px-3 py-3">Tài khoản</th>
                    <th className="w-36 px-3 py-3">Kết nối</th>
                    <th className="w-36 px-3 py-3">IP</th>
                    <th className="w-28 px-3 py-3">Trạng thái</th>
                    <th className="w-24 px-3 py-3">Hạn mức</th>
                    <th className="w-36 px-3 py-3">Thời gian còn lại</th>
                    <th className="w-28 px-3 py-3">Thành công/Lỗi</th>
                    <th className="w-28 px-3 py-3 text-right">Thao tác</th>
                  </tr>
                </thead>
                <tbody>
                  {currentRows.map((account) => {
                    const status = statusMeta[account.status];
                    const StatusIcon = status.icon;

                    return (
                      <tr
                        key={account.access_token}
                        className="border-b border-border/80 text-sm text-foreground/80 transition-colors hover:bg-muted/70"
                      >
                        <td className="px-3 py-3">
                          <Checkbox
                            checked={selectedIds.includes(account.access_token)}
                            onCheckedChange={(checked) => {
                              setSelectedIds((prev) =>
                                checked
                                  ? Array.from(new Set([...prev, account.access_token]))
                                  : prev.filter((item) => item !== account.access_token),
                              );
                            }}
                          />
                        </td>
                        <td className="px-3 py-3">
                          <div className="min-w-0">
                            <div className="truncate text-sm font-medium text-foreground" title={account.email ?? ""}>{account.email ?? "Chưa xác định"}</div>
                            {(account.status === "异常" || account.status === "禁用" || account.gpm_last_error) ? (
                              <div
                                className="mt-1 line-clamp-2 text-[11px] text-rose-600"
                                title={
                                  account.gpm_last_error === "account_locked"
                                    ? "Tài khoản đã bị khóa hoặc vô hiệu hóa"
                                    : account.gpm_last_error === "wrong_password"
                                      ? "Sai mật khẩu đăng nhập"
                                      : account.gpm_last_error === "not_logged_in"
                                        ? "Chưa đăng nhập hoặc phiên đã hết hạn"
                                        : (account.gpm_last_error ?? account.last_refresh_error ?? (account.status === "禁用" ? "Tài khoản đã bị vô hiệu hóa" : "Phiên đăng nhập cần được kiểm tra lại"))
                                }
                              >
                                {account.gpm_last_error === "account_locked"
                                  ? "Tài khoản đã bị khóa hoặc vô hiệu hóa"
                                  : account.gpm_last_error === "wrong_password"
                                    ? "Sai mật khẩu đăng nhập"
                                    : account.gpm_last_error === "not_logged_in"
                                      ? "Chưa đăng nhập hoặc phiên đã hết hạn"
                                      : (account.gpm_last_error ?? account.last_refresh_error ?? (account.status === "禁用" ? "Tài khoản đã bị vô hiệu hóa" : "Phiên đăng nhập cần được kiểm tra lại"))}
                              </div>
                            ) : null}
                            <div className="mt-1 flex items-center gap-1.5 font-mono text-[11px] text-muted-foreground">
                              <span className="truncate">{maskToken(account.access_token)}</span>
                            <button
                              type="button"
                              className="shrink-0 rounded p-1 transition-colors hover:bg-muted hover:text-foreground"
                              onClick={() => {
                                void navigator.clipboard.writeText(account.access_token);
                                toast.success("Đã sao chép token");
                              }}
                              aria-label="Sao chép access token"
                            >
                              <Copy className="size-4" />
                            </button>
                            </div>
                          </div>
                        </td>
                        <td className="px-3 py-3">
                          <div className="flex flex-wrap items-center gap-1.5">
                          <Badge variant="outline" className={cn("rounded-md font-semibold capitalize", accountTypeClass(account))}>
                            {displayAccountType(account)}
                          </Badge>
                          <Badge variant="outline" className={cn("rounded-md font-medium", accountSourceClass(account))}>
                            {displayAccountSource(account)}
                          </Badge>
                          {(account.gpm_profile_name || account.gpm_profile_id) ? (
                            <span
                              className="inline-flex items-center justify-center rounded-md border border-emerald-200 bg-emerald-50/90 p-1 dark:border-emerald-800/70 dark:bg-emerald-950/50"
                              title={`Đã kết nối profile GPM: ${account.gpm_profile_name || account.gpm_profile_id}`}
                              aria-label={`Đã kết nối profile GPM: ${account.gpm_profile_name || account.gpm_profile_id}`}
                            >
                              <svg className="size-3.5" viewBox="0 0 24 24" aria-hidden="true">
                                <circle cx="12" cy="12" r="10" fill="#EA4335" />
                                <path d="M12 12L20.66 7A10 10 0 0 1 12 22V12Z" fill="#FBBC05" />
                                <path d="M12 12L12 22A10 10 0 0 1 3.34 7L12 12Z" fill="#34A853" />
                                <circle cx="12" cy="12" r="4.6" fill="#FFFFFF" />
                                <circle cx="12" cy="12" r="3.4" fill="#4285F4" />
                              </svg>
                            </span>
                          ) : null}
                          </div>
                        </td>
                        <td className="px-3 py-3">
                          <span
                            className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-blue-200 bg-blue-50 px-2 py-1 font-mono text-xs font-semibold text-blue-700 dark:border-blue-800 dark:bg-blue-950/55 dark:text-blue-300"
                            title={displayProxyIp(account)}
                          >
                            <Network className="size-3.5 shrink-0" aria-hidden="true" />
                            <span className="truncate">{displayProxyIp(account)}</span>
                          </span>
                        </td>
                        <td className="px-3 py-3">
                          <Badge
                            variant={status.badge}
                            className="inline-flex items-center gap-1 rounded-md px-2 py-1"
                          >
                            <StatusIcon className="size-3.5" />
                            {accountStatusLabels[account.status]}
                          </Badge>
                        </td>
                        <td className="px-3 py-3">
                          <Badge variant="info" className="rounded-md">
                            {formatQuota(account)}
                          </Badge>
                        </td>
                        <td className="px-3 py-3 text-xs text-muted-foreground">
                          {(() => {
                            const restore = formatRestoreAt(account.restore_at);
                            return (
                              <span className="block truncate whitespace-nowrap font-medium text-foreground" title={restore.absolute}>{restore.relative || restore.absolute}</span>
                            );
                          })()}
                        </td>
                        <td className="px-3 py-3 text-xs">
                          <span className="font-semibold text-emerald-600">{account.success}</span>
                          <span className="mx-1.5 text-border">/</span>
                          <span className="font-semibold text-rose-500">{account.fail}</span>
                        </td>
                        <td className="px-3 py-3">
                          <div className="flex items-center justify-end gap-1 text-muted-foreground">
                            <button
                              type="button"
                              className="rounded-lg p-2 transition hover:bg-muted hover:text-foreground/80"
                              onClick={() => openProfileDialog(account)}
                              disabled={isUpdating}
                              aria-label="Xem chi tiết profile"
                              title="Xem chi tiết profile"
                            >
                              <Eye className="size-4" aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              className="rounded-lg p-2 transition hover:bg-muted hover:text-foreground/80"
                              onClick={() => void handleRefreshAccounts([account.access_token])}
                              disabled={isRefreshing || refreshingTokens.has(account.access_token)}
                              aria-label="Làm mới tài khoản"
                            >
                              <RefreshCw className={cn("size-4", (isRefreshing || refreshingTokens.has(account.access_token)) ? "animate-spin" : "")} />
                            </button>
                            <button
                              type="button"
                              className="rounded-lg p-2 transition hover:bg-rose-50 hover:text-rose-500"
                              onClick={() => void handleDeleteTokens([account.access_token])}
                              disabled={isDeleting}
                              aria-label="Xóa tài khoản"
                            >
                              <Trash2 className="size-4" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>

              {!isLoading && currentRows.length === 0 ? (
                <div className="flex flex-col items-center justify-center gap-3 px-6 py-14 text-center">
                  <div className="rounded-xl bg-muted p-3 text-muted-foreground">
                    <Search className="size-5" />
                  </div>
                  <div className="space-y-1">
                    <p className="text-sm font-medium text-foreground/80">{"Không có tài khoản phù hợp"}</p>
                    <p className="text-sm text-muted-foreground">{"Hãy thay đổi bộ lọc hoặc từ khóa tìm kiếm."}</p>
                  </div>
                </div>
              ) : null}
            </div>

            <div className="border-t border-border px-4 py-3">
              <div className="flex items-center justify-center gap-3 overflow-x-auto whitespace-nowrap">
                <div className="shrink-0 text-sm text-muted-foreground">
                {filteredAccounts.length === 0 ? 0 : startIndex + 1}–{Math.min(startIndex + Number(pageSize), filteredAccounts.length)} of {filteredAccounts.length}
                </div>

                <span className="shrink-0 text-sm leading-none text-muted-foreground">
                  Page {safePage} of {pageCount}
                </span>
                <Select
                  value={pageSize}
                  onValueChange={(value) => {
                    setPageSize(value);
                    setPage(1);
                  }}
                >
                  <SelectTrigger className="h-10 w-[108px] shrink-0 rounded-lg border-border bg-card text-sm leading-none">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="50">{"50/page"}</SelectItem>
                    <SelectItem value="100">{"100/page"}</SelectItem>
                  </SelectContent>
                </Select>
                <Button
                  variant="outline"
                  size="icon"
                  className="size-10 shrink-0 rounded-lg border-border bg-card"
                  disabled={safePage <= 1}
                  onClick={() => setPage((prev) => Math.max(1, prev - 1))}
                >
                  <ChevronLeft className="size-4" />
                </Button>
                {paginationItems.map((item, index) =>
                  item === "..." ? (
                    <span key={`ellipsis-${index}`} className="px-1 text-sm text-muted-foreground">
                      ...
                    </span>
                  ) : (
                    <Button
                      key={item}
                      variant={item === safePage ? "default" : "outline"}
                      className={cn(
                        "h-10 min-w-10 shrink-0 rounded-lg px-3",
                        item === safePage
                          ? "bg-primary text-primary-foreground hover:bg-primary/90"
                          : "border-border bg-card text-foreground/80",
                      )}
                      onClick={() => setPage(item)}
                    >
                      {item}
                    </Button>
                  ),
                )}
                <Button
                  variant="outline"
                  size="icon"
                  className="size-10 shrink-0 rounded-lg border-border bg-card"
                  disabled={safePage >= pageCount}
                  onClick={() => setPage((prev) => Math.min(pageCount, prev + 1))}
                >
                  <ChevronRight className="size-4" />
                </Button>
              </div>
            </div>
          </CardContent>
        </Card>
      </section>
    </>
  );
}

export default function AccountsPage() {
  const { isCheckingAuth, session } = useAuthGuard(["admin"]);

  if (isCheckingAuth || !session || session.role !== "admin") {
    return (
      <div className="flex min-h-[40vh] items-center justify-center">
        <LoaderCircle className="size-5 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return <AccountsPageContent />;
}
