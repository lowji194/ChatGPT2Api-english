"use client";

import { useEffect, useMemo, useState } from "react";
import { Activity, ChevronLeft, ChevronRight, Eye, ImageIcon, LoaderCircle, RefreshCw, ScrollText, Search, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { PageHeader } from "@/components/app/page-header";
import { DateRangeFilter } from "@/components/date-range-filter";
import { ImageLightbox } from "@/components/image-lightbox";
import { ImageThumbnail, getImageThumbnailUrl } from "@/components/image-thumbnail";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { deleteSystemLogs, fetchSystemLogs, type SystemLog } from "@/lib/api";
import { useAuthGuard } from "@/lib/use-auth-guard";

const LogType = {
  Call: "call",
  Account: "account",
} as const;

const logTextMap: Record<string, string> = {
  "Tạo văn bản · Thất bại": "Tạo văn bản · Thất bại",
  "Tạo văn bản · Hoàn tất": "Tạo văn bản · Hoàn tất",
  "管理员": "Quản trị viên",
  "管理员密钥": "Khóa quản trị",
  "调用失败": "Tạo nội dung thất bại",
  "文本生成调用失败": "Tạo văn bản thất bại",
  "流式调用失败": "Phản hồi luồng thất bại",
  "调用完成": "Hoàn tất",
  "流式调用结束": "Phản hồi luồng hoàn tất",
  "文本生成": "Tạo văn bản",
  "更新账号": "Đã cập nhật tài khoản",
  "正常": "Đang hoạt động",
};

function translateLogText(value: string) {
  return Object.entries(logTextMap).reduce((translated, [source, target]) => translated.replaceAll(source, target), value.trim());
}

function getDetailText(item: SystemLog, key: string) {
  const value = item.detail?.[key];
  return typeof value === "string" || typeof value === "number" ? translateLogText(String(value)) : "-";
}

function formatDuration(item: SystemLog) {
  const value = item.detail?.duration_ms;
  return typeof value === "number" ? `${(value / 1000).toFixed(2)} s` : "-";
}

function normalizeLogImageUrl(url: string) {
  return url.replace(/^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?(?=\/)/i, typeof window !== "undefined" ? window.location.origin : "");
}

function getUrls(item: SystemLog | null) {
  const urls = item?.detail?.urls;
  return Array.isArray(urls)
    ? urls.filter((url): url is string => typeof url === "string").map((url) => normalizeLogImageUrl(url))
    : [];
}

function getStatus(item: SystemLog) {
  const statusLabel = item.detail?.status_label;
  if (typeof statusLabel === "string" && statusLabel.trim()) return statusLabel.trim();
  const status = item.detail?.status;
  if (status === "success") return "Thành công";
  if (status === "warning") return "Cảnh báo";
  if (status === "failed") return "Thất bại";
  if (status === "denied") return "Bị từ chối";
  return "-";
}

function getStatusBadgeStyle(item: SystemLog | null): {
  variant: "success" | "warning" | "danger" | "info" | "violet" | "secondary";
  className?: string;
} {
  if (!item) return { variant: "secondary" };
  const status = String(item.detail?.status || "");
  const code = String(item.detail?.event_code || "");
  const label = getStatus(item).toLowerCase();

  if (code === "account_locked" || status === "denied" || label.includes("khóa tài khoản") || label.includes("bị từ chối")) {
    return {
      variant: "danger",
      className: "border-rose-300 bg-rose-100/90 text-rose-800 font-semibold dark:border-rose-700 dark:bg-rose-950/60 dark:text-rose-200",
    };
  }
  if (
    code === "wrong_password" ||
    code === "missing_2fa_secret" ||
    code === "otp_timeout" ||
    code === "otp_failed" ||
    label.includes("sai mật khẩu") ||
    label.includes("thiếu mã")
  ) {
    return {
      variant: "warning",
      className: "border-orange-300 bg-orange-50 text-orange-700 dark:border-orange-700 dark:bg-orange-950/50 dark:text-orange-300",
    };
  }
  if (code === "password_recovered" || label.includes("đổi mật khẩu")) {
    return { variant: "violet" };
  }
  if (
    code === "account_added" ||
    code === "account_restored" ||
    code === "account_imported" ||
    code === "account_updated" ||
    code === "account_credentials_updated" ||
    label.includes("đã thêm") ||
    label.includes("đã khôi phục") ||
    label.includes("đã cập nhật")
  ) {
    return { variant: "info" };
  }
  if (code === "account_deleted" || code === "account_trashed" || label.includes("đã xóa") || label.includes("thùng rác") || label.includes("vô hiệu hóa")) {
    return {
      variant: "secondary",
      className: "border-slate-300 bg-slate-100 text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300",
    };
  }
  if (status === "failed") {
    return { variant: "danger" };
  }
  if (status === "warning" || code === "proxy_rotated" || code === "cloudflare_blocked") {
    return { variant: "warning" };
  }
  if (status === "success") {
    return { variant: "success" };
  }
  return { variant: "secondary" };
}

function isFailureStatus(item: SystemLog | null) {
  const status = item?.detail?.status;
  return status === "failed" || status === "denied";
}

function getResponseText(item: SystemLog) {
  const detail = item.detail || {};
  if (item.type === LogType.Account) {
    const msg = detail.message;
    if (typeof msg === "string" && msg.trim()) return msg.trim();
    return translateLogText(item.summary || "-");
  }
  const error = detail.error;
  if (typeof error === "string" && error.trim()) return error.trim();
  const response = detail.response_text;
  if (typeof response === "string" && response.trim()) return response.trim();
  const urls = getUrls(item);
  if (urls.length) return `${urls.length} hình ảnh đã được tạo`;
  if (item.type === LogType.Call) return "Không có nội dung phản hồi trong nhật ký cũ";
  return translateLogText(item.summary || "-");
}

function getShortResponseText(item: SystemLog) {
  if (item.type !== LogType.Call) return getResponseText(item);
  const detail = item.detail || {};
  const urls = getUrls(item);
  const status = String(detail.status || "");
  if (urls.length) return `Đã tạo ${urls.length} hình ảnh`;
  if (status === "success") return "Đã trả phản hồi";
  if (status === "denied") return "Bị từ chối";
  if (status === "failed") {
    const err = String(detail.error || "").toLowerCase();
    if (err.includes("thời gian chờ") || err.includes("timeout")) return "Hết thời gian chờ";
    if (err.includes("chỉnh sửa ảnh")) return "Sai ngữ cảnh ảnh";
    if (err.includes("hạn mức") || err.includes("giới hạn") || err.includes("429")) return "Giới hạn lượt";
    if (err.includes("kết nối") || err.includes("thượng nguồn")) return "Lỗi kết nối";
    return "Xử lý thất bại";
  }
  return "-";
}

function getLogContent(item: SystemLog | null, key: string) {
  const value = item?.detail?.[key];
  return typeof value === "string" ? value.trim() : "";
}

function getAccountEmailsList(item: SystemLog | null): string[] {
  const raw = item?.detail?.emails;
  return Array.isArray(raw) ? raw.filter((v): v is string => typeof v === "string" && Boolean(v.trim())) : [];
}

const metadataFields = [
  ["account_email", "Tài khoản được chọn"],
  ["key_name", "Khóa truy cập"],
  ["client_ip", "IP gọi API"],
  ["role", "Vai trò"],
  ["endpoint", "Điểm cuối"],
  ["model", "Mô hình"],
  ["started_at", "Bắt đầu"],
  ["ended_at", "Kết thúc"],
] as const;

const accountStatusFilterOptions = [
  { value: "all", label: "Tất cả trạng thái" },
  { value: "success", label: "Thành công / Đã cập nhật" },
  { value: "wrong_password", label: "Sai mật khẩu" },
  { value: "account_locked", label: "Khóa tài khoản" },
  { value: "password_recovered", label: "Đã đổi mật khẩu" },
  { value: "proxy_rotated", label: "Đổi kết nối mạng" },
  { value: "warning", label: "Cảnh báo / Tạm hoãn" },
  { value: "failed", label: "Thất bại / Cần xử lý" },
] as const;

function LogsContent() {
  const [items, setItems] = useState<SystemLog[]>([]);
  const [type, setType] = useState<string>(LogType.Call);
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [detailLog, setDetailLog] = useState<SystemLog | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [lightboxIndex, setLightboxIndex] = useState(0);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [page, setPage] = useState(1);
  const [isLoading, setIsLoading] = useState(true);
  const [isDeleting, setIsDeleting] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [deletingItems, setDeletingItems] = useState<SystemLog[]>([]);
  const detailUrls = getUrls(detailLog);
  const detailImages = detailUrls.map((url, index) => ({ id: `${index}`, src: url }));
  const detailSystemPrompt = getLogContent(detailLog, "system_prompt");
  const detailUserMessage = getLogContent(detailLog, "user_message");
  const hasSeparatedRequest = Boolean(detailSystemPrompt || detailUserMessage);
  const detailEmails = getAccountEmailsList(detailLog);
  const isCallLog = type === LogType.Call;
  const pageSize = 15;
  const pageCount = Math.max(1, Math.ceil(items.length / pageSize));
  const safePage = Math.min(page, pageCount);
  const currentRows = items.slice((safePage - 1) * pageSize, safePage * pageSize);
  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const currentPageSelected = currentRows.length > 0 && currentRows.every((item) => selectedSet.has(item.id));
  const allSelected = items.length > 0 && items.every((item) => selectedSet.has(item.id));

  useEffect(() => {
    if (typeof window === "undefined") return;
    const tabParam = new URLSearchParams(window.location.search).get("tab");
    if (tabParam === LogType.Account || tabParam === LogType.Call) {
      setType(tabParam);
    }
  }, []);

  const handleTabChange = (nextTab: string) => {
    const normalized = nextTab === LogType.Account ? LogType.Account : LogType.Call;
    setType(normalized);
    setSelectedIds([]);
    setPage(1);
    if (typeof window !== "undefined") {
      const url = new URL(window.location.href);
      url.searchParams.set("tab", normalized);
      window.history.replaceState({}, "", url.toString());
    }
  };

  const loadLogs = async (overrides?: {
    type?: string;
    startDate?: string;
    endDate?: string;
    statusFilter?: string;
    searchQuery?: string;
  }) => {
    const activeType = overrides?.type ?? type;
    const activeStart = overrides?.startDate ?? startDate;
    const activeEnd = overrides?.endDate ?? endDate;
    const activeStatus = overrides?.statusFilter ?? statusFilter;
    const activeQuery = overrides?.searchQuery ?? searchQuery;

    setIsLoading(true);
    try {
      const data = await fetchSystemLogs({
        type: activeType,
        start_date: activeStart,
        end_date: activeEnd,
        status: activeType === LogType.Account && activeStatus !== "all" ? activeStatus : "",
        q: activeQuery.trim(),
      });
      setItems(data.items);
      setSelectedIds((current) => current.filter((id) => data.items.some((item) => item.id === id)));
      setPage(1);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Không thể tải nhật ký");
    } finally {
      setIsLoading(false);
    }
  };

  const clearFilters = () => {
    setStartDate("");
    setEndDate("");
    setStatusFilter("all");
    setSearchQuery("");
    void loadLogs({ startDate: "", endDate: "", statusFilter: "all", searchQuery: "" });
  };

  const openDetail = (item: SystemLog) => {
    setDetailLog(item);
    setDetailOpen(true);
  };

  const openLogImage = (item: SystemLog, index: number) => {
    setDetailLog(item);
    setLightboxIndex(index);
    setLightboxOpen(true);
  };

  const toggleIds = (ids: string[], checked: boolean) => {
    setSelectedIds((current) => checked ? Array.from(new Set([...current, ...ids])) : current.filter((id) => !ids.includes(id)));
  };

  const confirmDelete = async () => {
    const ids = deletingItems.map((item) => item.id);
    if (ids.length === 0) return;
    setIsDeleting(true);
    try {
      const data = await deleteSystemLogs(ids);
      toast.success(`Đã xóa ${data.removed} dòng nhật ký`);
      setDeletingItems([]);
      setSelectedIds((current) => current.filter((id) => !ids.includes(id)));
      if (detailLog && ids.includes(detailLog.id)) {
        setDetailOpen(false);
        setDetailLog(null);
      }
      await loadLogs();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Không thể xóa nhật ký");
    } finally {
      setIsDeleting(false);
    }
  };

  useEffect(() => {
    void loadLogs();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [type, startDate, endDate, statusFilter]);

  return (
    <section className="space-y-5">
      <PageHeader
        eyebrow="Giám sát"
        title="Nhật ký hoạt động"
        description={isCallLog ? "Theo dõi lịch sử các yêu cầu tạo nội dung, hình ảnh và tra cứu." : "Theo dõi chi tiết trạng thái đăng nhập, sai mật khẩu, khóa tài khoản, đổi kết nối mạng và cập nhật."}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {!isCallLog ? (
              <>
                <Input
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void loadLogs();
                  }}
                  placeholder="Tìm theo email hoặc nội dung..."
                  className="h-10 w-[230px] rounded-xl border-border bg-card"
                />
                <Select value={statusFilter} onValueChange={setStatusFilter}>
                  <SelectTrigger className="h-10 w-[195px] rounded-xl border-border bg-card"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {accountStatusFilterOptions.map((opt) => (
                      <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </>
            ) : null}
            <DateRangeFilter startDate={startDate} endDate={endDate} onChange={(start, end) => { setStartDate(start); setEndDate(end); }} />
            <Button variant="outline" onClick={clearFilters} className="h-10 rounded-xl border-border bg-card px-4 text-foreground/80">
              Xóa bộ lọc
            </Button>
            <Button onClick={() => void loadLogs()} disabled={isLoading} className="h-10 rounded-xl bg-slate-950 px-4 text-white hover:bg-slate-800">
              {isLoading ? <LoaderCircle className="size-4 animate-spin" /> : <Search className="size-4" />}
              Tìm kiếm
            </Button>
          </div>
        }
      />

      <Tabs value={type} onValueChange={handleTabChange}>
        <TabsList className="h-11 rounded-xl border border-border/80 bg-muted/70 p-1">
          <TabsTrigger value={LogType.Call} className="rounded-lg px-4">
            <ScrollText className="size-4" />
            <span>Lời gọi dịch vụ</span>
          </TabsTrigger>
          <TabsTrigger value={LogType.Account} className="rounded-lg px-4">
            <Activity className="size-4" />
            <span>Hoạt động tài khoản</span>
          </TabsTrigger>
        </TabsList>
      </Tabs>

      <Card className="overflow-hidden rounded-2xl border-border/80 bg-card/90 shadow-sm">
        <CardContent className="p-0">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-5 py-4">
            <div className="flex flex-wrap items-center gap-3 text-sm text-foreground/80">
              <span>{items.length} dòng nhật ký</span>
              <label className="flex items-center gap-2">
                <Checkbox checked={currentPageSelected} onCheckedChange={(checked) => toggleIds(currentRows.map((item) => item.id), Boolean(checked))} />
                {"Chọn tất cả trên trang"}
              </label>
              <label className="flex items-center gap-2">
                <Checkbox checked={allSelected} onCheckedChange={(checked) => toggleIds(items.map((item) => item.id), Boolean(checked))} />
                {"Chọn toàn bộ kết quả"}
              </label>
              {selectedIds.length > 0 ? <span className="font-medium text-foreground">{selectedIds.length} đã chọn</span> : null}
            </div>
            <div className="flex items-center gap-2">
              <Button variant="ghost" className="h-8 rounded-lg px-3 text-muted-foreground" onClick={() => void loadLogs()} disabled={isLoading}>
                <RefreshCw className={`size-4 ${isLoading ? "animate-spin" : ""}`} />
                Làm mới
              </Button>
              <button type="button" className="text-sm text-muted-foreground hover:text-foreground disabled:text-muted-foreground" onClick={() => setSelectedIds([])} disabled={selectedIds.length === 0 || isDeleting}>
                {"Bỏ chọn"}
              </button>
              <Button variant="outline" className="h-8 rounded-lg border-rose-200 bg-card px-3 text-rose-600 hover:bg-rose-50" onClick={() => setDeletingItems(items.filter((item) => selectedSet.has(item.id)))} disabled={selectedIds.length === 0 || isDeleting}>
                <Trash2 className="size-4" />
                {"Xóa mục đã chọn"}
              </Button>
            </div>
          </div>
          <div className="overflow-x-auto">
            <Table className="min-w-[1040px]">
              <TableHeader>
                <TableRow>
                  <TableHead className="w-12"></TableHead>
                  <TableHead>Thời gian</TableHead>
                  {isCallLog ? <TableHead>Khóa truy cập</TableHead> : <TableHead>Tài khoản</TableHead>}
                  {isCallLog ? <TableHead>Model</TableHead> : null}
                  {isCallLog ? <TableHead>IP truy cập</TableHead> : <TableHead>Hành động</TableHead>}
                  {isCallLog ? <TableHead>Thời lượng</TableHead> : null}
                  <TableHead>Trạng thái</TableHead>
                  {isCallLog ? <TableHead className="w-36">Hình ảnh</TableHead> : null}
                  <TableHead>{isCallLog ? "Phản hồi" : "Chi tiết sự kiện"}</TableHead>
                  <TableHead className="w-40">Thao tác</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {currentRows.map((item) => {
                  const urls = getUrls(item);
                  const badgeStyle = getStatusBadgeStyle(item);
                  return (
                    <TableRow key={item.id} className="text-foreground/80">
                      <TableCell>
                        <Checkbox checked={selectedSet.has(item.id)} onCheckedChange={(checked) => toggleIds([item.id], Boolean(checked))} />
                      </TableCell>
                      <TableCell className="whitespace-nowrap">{item.time}</TableCell>
                      {isCallLog ? (
                        <TableCell>{getDetailText(item, "key_name")}</TableCell>
                      ) : (
                        <TableCell className="max-w-[230px] truncate font-medium text-foreground" title={getDetailText(item, "email")}>
                          {getDetailText(item, "email")}
                        </TableCell>
                      )}
                      {isCallLog ? (
                        <TableCell className="whitespace-nowrap text-xs font-medium">{getDetailText(item, "model")}</TableCell>
                      ) : null}
                      {isCallLog ? (
                        <TableCell>{getDetailText(item, "client_ip")}</TableCell>
                      ) : (
                        <TableCell className="whitespace-nowrap">{getDetailText(item, "action")}</TableCell>
                      )}
                      {isCallLog ? <TableCell>{formatDuration(item)}</TableCell> : null}
                      <TableCell>
                        <Badge variant={badgeStyle.variant} className={`whitespace-nowrap rounded-md ${badgeStyle.className || ""}`}>
                          {getStatus(item)}
                        </Badge>
                      </TableCell>
                      {isCallLog ? (
                        <TableCell>
                          {urls.length ? (
                            <div className="flex items-center gap-1.5">
                              {urls.slice(0, 3).map((url, imageIndex) => (
                                <button
                                  key={`${url}-${imageIndex}`}
                                  type="button"
                                  className="relative size-9 overflow-hidden rounded-lg border border-border bg-muted"
                                  onClick={() => openLogImage(item, imageIndex)}
                                  title="Xem trước hình ảnh"
                                >
                                  <ImageThumbnail src={url} thumbnailSrc={getImageThumbnailUrl(url)} className="h-full w-full" />
                                </button>
                              ))}
                              {urls.length > 3 ? <span className="text-xs text-muted-foreground">+{urls.length - 3}</span> : null}
                            </div>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                              <ImageIcon className="size-3.5" />
                              -
                            </span>
                          )}
                        </TableCell>
                      ) : null}
                      <TableCell className={isCallLog ? "whitespace-nowrap" : "max-w-[460px]"}>
                        <p className={`line-clamp-2 leading-5 ${isFailureStatus(item) ? "text-rose-500" : "text-foreground/75"}`} title={getResponseText(item)}>
                          {getShortResponseText(item)}
                        </p>
                      </TableCell>
                      <TableCell>
                        <div className="flex items-center gap-1">
                          <Button size="icon" variant="ghost" className="size-8 rounded-lg text-foreground/80" title="Xem chi tiết" aria-label="Xem chi tiết" onClick={() => openDetail(item)}>
                            <Eye className="size-4" />
                          </Button>
                          <Button size="icon" variant="ghost" className="size-8 rounded-lg text-rose-600 hover:bg-rose-50 hover:text-rose-700" title="Xóa" aria-label="Xóa" onClick={() => setDeletingItems([item])}>
                            <Trash2 className="size-4" />
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
          <div className="flex items-center justify-end gap-2 border-t border-border px-4 py-3 text-sm text-muted-foreground">
            <span>Trang {safePage} / {pageCount} · {items.length} dòng</span>
            <Button variant="outline" size="icon" className="size-9 rounded-lg border-border bg-card" disabled={safePage <= 1} onClick={() => setPage((value) => Math.max(1, value - 1))}>
              <ChevronLeft className="size-4" />
            </Button>
            <Button variant="outline" size="icon" className="size-9 rounded-lg border-border bg-card" disabled={safePage >= pageCount} onClick={() => setPage((value) => Math.min(pageCount, value + 1))}>
              <ChevronRight className="size-4" />
            </Button>
          </div>
          {!isLoading && items.length === 0 ? <div className="px-6 py-14 text-center text-sm text-muted-foreground">{"Không tìm thấy nhật ký phù hợp"}</div> : null}
        </CardContent>
      </Card>

      <Dialog open={detailOpen} onOpenChange={setDetailOpen}>
        <DialogContent className="flex h-[min(90vh,900px)] w-[min(94vw,1100px)] max-w-none flex-col overflow-hidden rounded-2xl p-0">
          <DialogHeader className="shrink-0 border-b border-border px-6 py-5 pr-14">
            <DialogTitle>{detailLog?.type === LogType.Call ? "Chi tiết yêu cầu dịch vụ" : "Chi tiết hoạt động tài khoản"}</DialogTitle>
            <DialogDescription className="mt-1">
              {detailLog?.type === LogType.Call ? "Thông tin xử lý, dữ liệu gửi đi và kết quả nhận về." : "Thông tin trạng thái, tài khoản tác động và diễn biến chi tiết."}
            </DialogDescription>
          </DialogHeader>
          <div className="flex-1 overflow-y-auto px-6 py-5">
            {detailLog?.type === LogType.Account ? (
              <div className="space-y-5">
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <div className="rounded-xl border border-border bg-muted/45 p-4">
                    <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Trạng thái</p>
                    <Badge variant={getStatusBadgeStyle(detailLog).variant} className={`mt-2 rounded-md ${getStatusBadgeStyle(detailLog).className || ""}`}>
                      {getStatus(detailLog)}
                    </Badge>
                  </div>
                  <div className="min-w-0 rounded-xl border border-border bg-muted/45 p-4">
                    <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Tài khoản</p>
                    <p className="mt-2 truncate font-semibold text-foreground" title={getDetailText(detailLog, "email")}>{getDetailText(detailLog, "email")}</p>
                  </div>
                  <div className="min-w-0 rounded-xl border border-border bg-muted/45 p-4">
                    <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Hành động</p>
                    <p className="mt-2 truncate font-semibold text-foreground">{getDetailText(detailLog, "action")}</p>
                  </div>
                  <div className="min-w-0 rounded-xl border border-border bg-muted/45 p-4">
                    <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Thời gian</p>
                    <p className="mt-2 font-semibold text-foreground">{detailLog.time}</p>
                  </div>
                </div>

                <div className="rounded-xl border border-border bg-card p-5 text-sm">
                  <p className="text-xs text-muted-foreground">Nguồn phát sinh</p>
                  <p className="mt-1 font-medium text-foreground">{getDetailText(detailLog, "source")}</p>
                </div>

                <section>
                  <h3 className="mb-2 text-sm font-semibold text-foreground">Diễn biến chi tiết</h3>
                  <div className={`max-h-72 overflow-y-auto whitespace-pre-wrap rounded-xl border p-4 text-sm leading-6 [overflow-wrap:anywhere] ${isFailureStatus(detailLog) ? "border-rose-500/25 bg-rose-500/5 text-rose-500" : "border-emerald-500/25 bg-emerald-500/5 text-foreground/90"}`}>
                    {getResponseText(detailLog)}
                  </div>
                </section>

                {detailEmails.length > 0 ? (
                  <section>
                    <h3 className="mb-2 text-sm font-semibold text-foreground">Danh sách tài khoản liên quan ({detailEmails.length})</h3>
                    <div className="max-h-56 overflow-y-auto rounded-xl border border-border bg-muted/45 p-4 text-sm leading-6 text-foreground/90">
                      {detailEmails.map((em) => (
                        <div key={em}>{em}</div>
                      ))}
                    </div>
                  </section>
                ) : null}
              </div>
            ) : (
              <div className="space-y-5">
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
                  <div className="rounded-xl border border-border bg-muted/45 p-4">
                    <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Trạng thái</p>
                    <Badge variant={isFailureStatus(detailLog) ? "danger" : "success"} className="mt-2 rounded-md">
                      {detailLog ? getStatus(detailLog) : "-"}
                    </Badge>
                  </div>
                  <div className="rounded-xl border border-border bg-muted/45 p-4">
                    <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Thời lượng</p>
                    <p className="mt-2 font-semibold text-foreground">{detailLog ? formatDuration(detailLog) : "-"}</p>
                  </div>
                  {metadataFields.slice(0, 3).map(([key, label]) => (
                    <div key={key} className="min-w-0 rounded-xl border border-border bg-muted/45 p-4">
                      <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</p>
                      <p className="mt-2 truncate font-semibold text-foreground" title={detailLog ? getDetailText(detailLog, key) : "-"}>{detailLog ? getDetailText(detailLog, key) : "-"}</p>
                    </div>
                  ))}
                </div>

                <div className="grid gap-x-8 gap-y-4 rounded-xl border border-border bg-card p-5 text-sm sm:grid-cols-2 lg:grid-cols-4">
                  {metadataFields.slice(3).map(([key, label]) => (
                    <div key={key} className="min-w-0">
                      <p className="text-xs text-muted-foreground">{label}</p>
                      <p className="mt-1 font-medium text-foreground [overflow-wrap:anywhere]">{detailLog ? getDetailText(detailLog, key) : "-"}</p>
                    </div>
                  ))}
                </div>

                {detailSystemPrompt ? (
                  <section>
                    <h3 className="mb-2 text-sm font-semibold text-foreground">Chỉ dẫn hệ thống</h3>
                    <div className="max-h-72 overflow-y-auto whitespace-pre-wrap rounded-xl border border-sky-500/25 bg-sky-500/5 p-4 font-mono text-sm leading-6 text-foreground/90 [overflow-wrap:anywhere]">
                      {detailSystemPrompt}
                    </div>
                  </section>
                ) : null}

                {detailUserMessage ? (
                  <section>
                    <h3 className="mb-2 text-sm font-semibold text-foreground">Nội dung tin nhắn</h3>
                    <div className="max-h-72 overflow-y-auto whitespace-pre-wrap rounded-xl border border-border bg-muted/45 p-4 text-base leading-7 text-foreground/90 [overflow-wrap:anywhere]">
                      {detailUserMessage}
                    </div>
                  </section>
                ) : null}

                {!hasSeparatedRequest && typeof detailLog?.detail?.request_text === "string" && detailLog.detail.request_text ? (
                  <section>
                    <h3 className="mb-2 text-sm font-semibold text-foreground">Nội dung yêu cầu</h3>
                    <div className="max-h-72 overflow-y-auto whitespace-pre-wrap rounded-xl border border-border bg-muted/45 p-4 text-base leading-7 text-foreground/90 [overflow-wrap:anywhere]">
                      {detailLog.detail.request_text}
                    </div>
                  </section>
                ) : null}

                <section>
                  <h3 className="mb-2 text-sm font-semibold text-foreground">Phản hồi</h3>
                  <div className={`max-h-72 overflow-y-auto whitespace-pre-wrap rounded-xl border p-4 text-sm leading-6 [overflow-wrap:anywhere] ${isFailureStatus(detailLog) ? "border-rose-500/25 bg-rose-500/5 text-rose-500" : "border-emerald-500/25 bg-emerald-500/5 text-foreground/90"}`}>
                    {detailLog ? getResponseText(detailLog) : "-"}
                  </div>
                </section>

                {detailUrls.length ? (
                  <section>
                    <h3 className="mb-2 text-sm font-semibold text-foreground">Hình ảnh trả về</h3>
                    <div className="grid gap-3 sm:grid-cols-2 md:grid-cols-3">
                    {detailUrls.map((url, index) => (
                      <button
                        key={url}
                        type="button"
                        className="aspect-square overflow-hidden rounded-xl border border-border bg-muted"
                        onClick={() => {
                          setLightboxIndex(index);
                          setLightboxOpen(true);
                        }}
                      >
                        <img src={url} alt="" className="h-full w-full object-cover" />
                      </button>
                    ))}
                    </div>
                  </section>
                ) : null}
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>
      <ImageLightbox
        images={detailImages}
        currentIndex={lightboxIndex}
        open={lightboxOpen}
        onOpenChange={setLightboxOpen}
        onIndexChange={setLightboxIndex}
      />
      <Dialog open={deletingItems.length > 0} onOpenChange={(open) => (!open ? setDeletingItems([]) : null)}>
        <DialogContent showCloseButton={false} className="rounded-2xl p-6">
          <DialogHeader className="gap-2">
            <DialogTitle>{deletingItems.length === 1 ? "Xóa nhật ký" : "Xóa các nhật ký đã chọn"}</DialogTitle>
            <DialogDescription className="text-sm leading-6">
              Bạn có chắc chắn muốn xóa {deletingItems.length} dòng nhật ký? Thao tác này không thể hoàn tác.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" className="rounded-xl" onClick={() => setDeletingItems([])} disabled={isDeleting}>
              {"Hủy"}
            </Button>
            <Button className="rounded-xl bg-rose-600 text-white hover:bg-rose-700" onClick={() => void confirmDelete()} disabled={isDeleting || deletingItems.length === 0}>
              {isDeleting ? <LoaderCircle className="size-4 animate-spin" /> : null}
              {"Xác nhận xóa"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}

export default function LogsPage() {
  const { isCheckingAuth, session } = useAuthGuard(["admin"]);
  if (isCheckingAuth || !session || session.role !== "admin") {
    return <div className="flex min-h-[40vh] items-center justify-center"><LoaderCircle className="size-5 animate-spin text-muted-foreground" /></div>;
  }
  return <LogsContent />;
}
