"use client";

import { useEffect, useMemo, useState } from "react";
import {
  CalendarClock, ChartNoAxesColumnIncreasing, CheckCircle2, Clock3, Copy, KeyRound,
  LoaderCircle, Pencil, Plus, RefreshCw, RotateCcw, Search, Trash2, ChevronDown,
} from "lucide-react";
import { toast } from "sonner";

import { PageHeader } from "@/components/app/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useAuthGuard } from "@/lib/use-auth-guard";
import { httpRequest } from "@/lib/request";

type Rental = {
  id: string; name: string; customer: string; key_prefix: string; key?: string;
  enabled: boolean; created_at: string; expires_at: string;
  used_total: number; rpm_limit: number; rpm_used: number;
  allowed_models: string[]; notes: string; price_vnd: number;
  last_used_at: string | null; status: "active" | "expired" | "rate_limited" | "disabled";
  can_reveal: boolean;
};
type Form = {
  name: string; duration_days: number;
  rpm_limit: number; allowed_models: string[]; notes: string; price_vnd: number;
};
const emptyForm: Form = {
  name: "", duration_days: 30,
  rpm_limit: 60, allowed_models: [], notes: "", price_vnd: 0,
};
const statusNames = { active: "Đang hoạt động", expired: "Hết hạn", rate_limited: "Quá tốc độ", disabled: "Tạm khóa" };
const statusColors = { active: "success", expired: "danger", rate_limited: "warning", disabled: "secondary" } as const;
const statusClasses: Record<Rental["status"], string> = {
  active: "",
  rate_limited: "",
  expired: "",
  disabled: "border-slate-300 bg-slate-100 text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300",
};

function dateText(value: string | null) {
  if (!value) return "—";
  return new Intl.DateTimeFormat("vi-VN", {
    timeZone: "Asia/Ho_Chi_Minh", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit",
  }).format(new Date(value));
}

function expiryDisplay(value: string | null) {
  if (!value) return { label: "—", remaining: "—", tone: "normal" as const };
  const datePart = new Intl.DateTimeFormat("vi-VN", {
    timeZone: "Asia/Ho_Chi_Minh", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(new Date(value));
  const diffMs = new Date(value).getTime() - Date.now();
  if (diffMs <= 0) {
    return { label: `23:59 ${datePart}`, remaining: "Đã hết hạn", tone: "expired" as const };
  }
  const totalMinutes = Math.floor(diffMs / 60000);
  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const minutes = totalMinutes % 60;
  const parts: string[] = [];
  if (days > 0) parts.push(`${days} ngày`);
  if (hours > 0) parts.push(`${hours} giờ`);
  if (days === 0 && hours === 0) parts.push(`${Math.max(1, minutes)} phút`);
  const tone = diffMs <= 7 * 86400000 ? ("soon" as const) : ("normal" as const);
  return {
    label: `23:59 ${datePart}`,
    remaining: `Còn ${parts.join(" ")}`,
    tone,
  };
}

function displayClientPackageName(item: Rental) {
  const name = item.name?.trim() || "";
  const customer = item.customer?.trim() || "";
  if (customer && customer !== name) return `${name} · ${customer}`;
  return name || customer || "—";
}

const numberText = (value: number) => new Intl.NumberFormat("vi-VN").format(value);
function ModelPicker({ value, options, onChange, loading, retry }: {
  value: string[]; options: string[]; onChange: (value: string[]) => void; loading: boolean; retry: () => void;
}) {
  const [query, setQuery] = useState("");
  const models = [...new Set([...options, ...value])].filter((m) => m.toLowerCase().includes(query.toLowerCase()));
  return <Popover>
    <PopoverTrigger asChild><Button type="button" variant="outline" className="w-full justify-between font-normal">
      <span className="truncate">{value.length ? value.join(", ") : "Tất cả model"}</span><ChevronDown className="size-4 shrink-0" />
    </Button></PopoverTrigger>
    <PopoverContent align="end" collisionPadding={12} className="z-[80] w-[min(320px,85vw)] space-y-2 pointer-events-auto">
      <Input placeholder="Tìm model..." value={query} onChange={(e) => setQuery(e.target.value)} />
      <Button type="button" variant="ghost" size="sm" onClick={() => onChange([])}>Bỏ chọn tất cả · Không hạn chế</Button>
      <div className="max-h-[min(14rem,40vh)] overflow-y-auto overscroll-contain space-y-1">
        {models.map((m) => <label key={m} className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-xs hover:bg-muted">
          <input type="checkbox" checked={value.includes(m)} onChange={(e) => onChange(e.target.checked ? [...value, m] : value.filter((v) => v !== m))} />
          <span className="break-all">{m}</span>
        </label>)}
        {!models.length && <p className="p-2 text-xs text-muted-foreground">{loading ? "Đang tải model..." : "Không có model phù hợp"}</p>}
      </div>
      {!options.length && !loading && <Button variant="outline" size="sm" type="button" onClick={retry}>Tải lại danh sách</Button>}
    </PopoverContent>
  </Popover>;
}

function FormField({ title, children, span }: {title: string; children: React.ReactNode; span?: boolean }) {
  return <label className={`block space-y-1.5 ${span ? "sm:col-span-2" : ""}`}>
    <span className="text-xs font-medium text-muted-foreground">{title}</span>{children}
  </label>;
}

export default function RentalsPage() {
  const { session, isCheckingAuth } = useAuthGuard(["admin"]);
  const [items, setItems] = useState<Rental[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState("");
  const [form, setForm] = useState<Form>({ ...emptyForm });
  const [createOpen, setCreateOpen] = useState(false);
  const [edit, setEdit] = useState<Rental | null>(null);
  const [renew, setRenew] = useState<Rental | null>(null);
  const [renewDays, setRenewDays] = useState(30);
  const [models, setModels] = useState<string[]>([]);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [deleteItem, setDeleteItem] = useState<Rental | null>(null);
  const [issuedKey, setIssuedKey] = useState("");
  const [rotateItem, setRotateItem] = useState<Rental | null>(null);

  const reload = async () => {
    try {
      const response = await httpRequest<{items: Rental[]}>("/api/rentals");
      setItems(response.items);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Không tải được dữ liệu key");
    } finally {
      setLoading(false);
    }
  };

  const loadModels = async () => {
    setModelsLoading(true);
    try {
      const response = await httpRequest<{data: {id: string}[]}>("/api/models");
      setModels([...new Set(response.data.map((model) => model.id).filter(Boolean))].sort());
    } catch (error) { toast.error(error instanceof Error ? error.message : "Không tải được danh sách model"); }
    finally { setModelsLoading(false); }
  };
  useEffect(() => {
    if (!isCheckingAuth && session?.role === "admin") {
      void reload();
      const timer = window.setInterval(() => void reload(), 15000);
      return () => window.clearInterval(timer);
    }
  }, [isCheckingAuth, session?.role]);

  const filtered = useMemo(() => items.filter((item) =>
    [item.name, item.customer, item.key || item.key_prefix].some((v) =>
      v.toLocaleLowerCase("vi").includes(filter.toLocaleLowerCase("vi")))), [items, filter]);
  const stats = useMemo(() => ({
    active: items.filter((item) => (item.status === "active" || item.status === "rate_limited")).length,
    expiring: items.filter((item) => item.enabled && (item.status === "active" || item.status === "rate_limited") &&
      new Date(item.expires_at).getTime() - Date.now() <= 7 * 86400000).length,
    used: items.reduce((sum, item) => sum + item.used_total, 0),
  }), [items]);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    try { await action(); await reload(); }
    catch (error) { toast.error(error instanceof Error ? error.message : "Thao tác thất bại"); }
    finally { setBusy(false); }
  };
  const openCreate = () => { setForm({ ...emptyForm }); setCreateOpen(true); void loadModels(); };
  const openEdit = (item: Rental) => {
    setForm({
      name: displayClientPackageName(item), duration_days: 30,
      rpm_limit: item.rpm_limit,
      allowed_models: item.allowed_models, notes: item.notes, price_vnd: item.price_vnd,
    });
    setEdit(item);
    void loadModels();
  };
  const commonFields = (isCreate: boolean) => (
    <div className="grid max-h-[62vh] grid-cols-1 gap-3 overflow-y-auto pr-1 sm:grid-cols-2">
      <FormField title="Tên khách hàng / Gói" span={!isCreate}><Input required maxLength={120} value={form.name}
        onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Khách A · Gói Pro" /></FormField>
      {isCreate ? <FormField title="Thời hạn (ngày, hết hạn 23:59)">
        <Input type="number" min={1} max={3650} value={form.duration_days}
          onChange={(e) => setForm({ ...form, duration_days: Number(e.target.value) })} />
      </FormField> : null}
      <div className="space-y-1.5">
        <span className="text-xs font-medium text-muted-foreground">Model được phép</span>
        <ModelPicker value={form.allowed_models} options={models} loading={modelsLoading} retry={() => void loadModels()}
          onChange={(value) => setForm((prev) => ({ ...prev, allowed_models: value }))} />
      </div>
      <FormField title="Tốc độ tối đa (request/phút)">
        <Input type="number" min={1} max={10000} value={form.rpm_limit}
          onChange={(e) => setForm({ ...form, rpm_limit: Number(e.target.value) })} />
      </FormField>
      <FormField title="Giá gói tham khảo (VNĐ)">
        <Input type="number" min={0} value={form.price_vnd}
          onChange={(e) => setForm({ ...form, price_vnd: Number(e.target.value) })} />
      </FormField>
      <FormField title="Ghi chú" span>
        <textarea rows={2} maxLength={2000} className="w-full rounded-lg border border-input bg-card p-3 text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/30"
          value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
      </FormField>
    </div>
  );
  const payload = () => ({
    name: form.name.trim(), customer: "",
    rpm_limit: form.rpm_limit,
    allowed_models: form.allowed_models, notes: form.notes.trim(),
    price_vnd: form.price_vnd,
  });
  const create = () => run(async () => {
    const res = await httpRequest<{key: string}>("/api/rentals", {
      method: "POST", body: { ...payload(), duration_days: form.duration_days },
    });
    setCreateOpen(false);
    setIssuedKey(res.key);
    toast.success("Đã cấp API Key");
  });
  const update = () => {
    if (!edit) return;
    return run(async () => {
      await httpRequest(`/api/rentals/${edit.id}`, { method: "PATCH", body: payload() });
      setEdit(null);
      toast.success("Đã cập nhật gói");
    });
  };
  const doRenew = () => {
    if (!renew) return;
    return run(async () => {
      await httpRequest(`/api/rentals/${renew.id}/renew`, {
        method: "POST", body: { extend_days: renewDays },
      });
      setRenew(null);
      toast.success("Đã gia hạn");
    });
  };
  const toggle = (item: Rental) => run(async () => {
    await httpRequest(`/api/rentals/${item.id}`, {
      method: "PATCH", body: { enabled: !item.enabled },
    });
    toast.success(item.enabled ? "Đã chuyển sang Tạm khóa" : "Đã chuyển sang Đang hoạt động");
  });
  const doDelete = () => {
    if (!deleteItem) return;
    return run(async () => {
      await httpRequest(`/api/rentals/${deleteItem.id}`, { method: "DELETE" });
      setDeleteItem(null);
      toast.success("Đã xóa key");
    });
  };
  const copyKeyText = async (val: string) => {
    try { await navigator.clipboard.writeText(val); toast.success("Đã sao chép API Key"); }
    catch { toast.error("Không thể sao chép"); }
  };
  const rotateKey = () => {
    if (!rotateItem) return;
    return run(async () => {
      const response = await httpRequest<{key: string}>(`/api/rentals/${rotateItem.id}/rotate`, { method: "POST" });
      setRotateItem(null);
      setIssuedKey(response.key);
      toast.success("Đã tạo lại API Key");
    });
  };

  if (isCheckingAuth || !session || session.role !== "admin") {
    return <div className="flex min-h-[40vh] items-center justify-center"><LoaderCircle className="size-6 animate-spin text-muted-foreground" /></div>;
  }
  return <div className="space-y-5">
    <PageHeader eyebrow="API Access · Rental Management" title="Quản lý cho thuê API Key"
      description="Cấp quyền theo thời hạn, tốc độ và model. Hạn sử dụng chốt 23:59 của ngày hết hạn."
      actions={<div className="flex gap-2"><Button variant="outline" onClick={() => void reload()}><RefreshCw /> Làm mới</Button>
        <Button onClick={openCreate}><Plus /> Cấp API Key</Button></div>} />

    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      {[
        { label: "Tổng API Key", value: items.length, icon: KeyRound, color: "text-blue-600 dark:text-blue-400" },
        { label: "Đang hoạt động", value: stats.active, icon: CheckCircle2, color: "text-emerald-600 dark:text-emerald-400" },
        { label: "Hết hạn trong 7 ngày", value: stats.expiring, icon: CalendarClock, color: "text-amber-600 dark:text-amber-400" },
        { label: "Tổng lượt đã sử dụng", value: stats.used, icon: ChartNoAxesColumnIncreasing, color: "text-violet-600 dark:text-violet-400" },
      ].map((card) => <Card key={card.label} className="flex-row items-center gap-3 p-4">
        <div className={`rounded-lg bg-muted p-2.5 ${card.color}`}><card.icon className="size-5" /></div>
        <div><p className="text-xs text-muted-foreground">{card.label}</p><p className="text-xl font-bold tabular-nums">{numberText(card.value)}</p></div>
      </Card>)}
    </div>

    <Card className="overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border p-4">
        <div><h2 className="font-semibold">Danh sách key cho thuê</h2><p className="text-xs text-muted-foreground">{filtered.length} key · Quản lý độc lập với API Key nội bộ</p></div>
        <div className="relative w-full sm:w-64"><Search className="absolute top-3 left-3 size-4 text-muted-foreground" />
          <Input className="pl-9" value={filter} placeholder="Tìm khách hàng, key..." onChange={(e) => setFilter(e.target.value)} /></div>
      </div>
      <div className="overflow-x-auto"><table className="w-full min-w-[1160px] text-left text-sm">
        <thead className="bg-muted/50 text-xs text-muted-foreground"><tr>
          {["Khách / Gói & Key", "Trạng thái", "Ngày đăng ký", "Thời hạn", "Lượt đã dùng", "Tốc độ", "Model", "Giá gói", "Thao tác"].map((label) =>
            <th key={label} className="px-4 py-3 font-medium">{label}</th>)}
        </tr></thead>
        <tbody className="divide-y divide-border">
          {filtered.map((item) => {
            const fullKey = item.key || item.key_prefix;
            const exp = expiryDisplay(item.expires_at);
            const titleName = displayClientPackageName(item);
            return <tr key={item.id} className="align-middle hover:bg-muted/30">
            <td className="max-w-[320px] px-4 py-3">
              <p className="truncate font-semibold" title={titleName}>{titleName}</p>
              <div className="mt-1 flex items-center gap-1.5">
                <code className="break-all text-[11px] text-sky-600 dark:text-sky-400">{fullKey}</code>
                {item.key ? (
                  <button
                    type="button"
                    onClick={() => void copyKeyText(item.key!)}
                    className="shrink-0 rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                    title="Sao chép API Key"
                    aria-label="Sao chép API Key"
                  >
                    <Copy className="size-3.5" />
                  </button>
                ) : null}
              </div>
            </td>
            <td className="px-4 py-3">
              <button
                type="button"
                disabled={busy}
                onClick={() => void toggle(item)}
                title={item.enabled ? "Nhấn để tạm khóa" : "Nhấn để mở khóa"}
                className="cursor-pointer rounded-full transition-opacity hover:opacity-80 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Badge variant={statusColors[item.status]} className={statusClasses[item.status]}>{statusNames[item.status]}</Badge>
              </button>
            </td>
            <td className="px-4 py-3 whitespace-nowrap">
              <span className="font-medium">{dateText(item.created_at)}</span>
              <p className="mt-1 text-xs text-muted-foreground">Lần cuối: {dateText(item.last_used_at)}</p>
            </td>
            <td className="px-4 py-3 whitespace-nowrap">
              <span className="font-medium">{exp.label}</span>
              <p className={`mt-1 text-xs font-medium ${exp.tone === "expired" ? "text-rose-600 dark:text-rose-400" : exp.tone === "soon" ? "text-amber-600 dark:text-amber-400" : "text-emerald-600 dark:text-emerald-400"}`}>{exp.remaining}</p>
            </td>
            <td className="px-4 py-3 whitespace-nowrap">
              <p className="font-semibold tabular-nums">{numberText(item.used_total)}</p>
              <p className="mt-1 text-xs text-muted-foreground">Không giới hạn</p></td>
            <td className="px-4 py-3 whitespace-nowrap tabular-nums">{numberText(item.rpm_used)} / {numberText(item.rpm_limit)} RPM</td>
            <td className="max-w-44 px-4 py-3 text-xs">{item.allowed_models.length ? item.allowed_models.join(", ") : <span className="text-muted-foreground">Tất cả</span>}</td>
            <td className="px-4 py-3 whitespace-nowrap">{item.price_vnd ? `${numberText(item.price_vnd)} ₫` : "—"}</td>
            <td className="px-4 py-3"><div className="flex items-center gap-1">
              <Button size="sm" variant="outline" title="Gia hạn" onClick={() => { setRenew(item); setRenewDays(30); }}><Clock3 /> Gia hạn</Button>
              <Button size="icon" variant="ghost" title="Tạo lại API Key" onClick={() => setRotateItem(item)}><RotateCcw /></Button>
              <Button size="icon" variant="ghost" title="Sửa gói" onClick={() => openEdit(item)}><Pencil /></Button>
              <Button size="icon" variant="ghost" title="Xóa key" onClick={() => setDeleteItem(item)}><Trash2 className="text-rose-500" /></Button>
            </div></td>
          </tr>;})}
          {!filtered.length ? <tr><td colSpan={9} className="px-4 py-12 text-center text-muted-foreground">
            {loading ? "Đang tải dữ liệu..." : "Chưa có API Key phù hợp. Chọn Cấp API Key để bắt đầu."}
          </td></tr> : null}
        </tbody></table></div>
    </Card>

    <Dialog open={createOpen} onOpenChange={setCreateOpen}><DialogContent className="max-w-[620px]">
      <DialogHeader><DialogTitle>Cấp API Key cho thuê</DialogTitle><DialogDescription>Key mới hoạt động ngay sau khi tạo và hết hạn lúc 23:59 của ngày hết hạn.</DialogDescription></DialogHeader>
      {commonFields(true)}
      <DialogFooter><Button variant="outline" onClick={() => setCreateOpen(false)}>Hủy</Button>
        <Button disabled={busy || !form.name.trim()} onClick={() => void create()}>{busy ? <LoaderCircle className="animate-spin" /> : <Plus />} Tạo Key</Button></DialogFooter>
    </DialogContent></Dialog>

    <Dialog open={Boolean(edit)} onOpenChange={(value) => { if (!value) setEdit(null); }}><DialogContent className="max-w-[620px]">
      <DialogHeader><DialogTitle>Chỉnh sửa gói API</DialogTitle><DialogDescription>Thay đổi tốc độ, quyền model hoặc thông tin khách hàng / gói.</DialogDescription></DialogHeader>
      {commonFields(false)}
      <DialogFooter><Button variant="outline" onClick={() => setEdit(null)}>Hủy</Button>
        <Button disabled={busy || !form.name.trim()} onClick={() => void update()}>Lưu thay đổi</Button></DialogFooter>
    </DialogContent></Dialog>

    <Dialog open={Boolean(renew)} onOpenChange={(value) => { if (!value) setRenew(null); }}><DialogContent>
      <DialogHeader><DialogTitle>Gia hạn · {renew?.name}</DialogTitle>
        <DialogDescription>Cộng thêm số ngày vào hạn hiện tại (chốt 23:59 của ngày hết hạn). Key cũ vẫn giữ nguyên.</DialogDescription></DialogHeader>
      <div className="grid gap-3 sm:grid-cols-2">
        <FormField title="Cộng thêm ngày"><Input type="number" min={1} max={3650} value={renewDays} onChange={(e) => setRenewDays(Number(e.target.value))} /></FormField>
      </div>
      <p className="text-xs text-muted-foreground">Không giới hạn tổng lượt gọi. Gia hạn không xóa lịch sử sử dụng.</p>
      <DialogFooter><Button variant="outline" onClick={() => setRenew(null)}>Hủy</Button><Button disabled={busy} onClick={() => void doRenew()}><RefreshCw /> Xác nhận gia hạn</Button></DialogFooter>
    </DialogContent></Dialog>

    <Dialog open={Boolean(issuedKey)} onOpenChange={(value) => { if (!value) setIssuedKey(""); }}><DialogContent>
      <DialogHeader><DialogTitle>API Key</DialogTitle><DialogDescription>Bạn có thể sao chép trực tiếp key này từ bảng quản lý.</DialogDescription></DialogHeader>
      <div className="flex items-center gap-2 rounded-lg border border-border bg-muted/50 p-3">
        <code className="min-w-0 flex-1 break-all text-xs">{issuedKey}</code>
        <Button size="icon" onClick={() => void copyKeyText(issuedKey)}><Copy /></Button>
      </div><DialogFooter><Button onClick={() => setIssuedKey("")}>Đã lưu key</Button></DialogFooter>
    </DialogContent></Dialog>

    <Dialog open={Boolean(rotateItem)} onOpenChange={(value) => { if (!value) setRotateItem(null); }}><DialogContent>
      <DialogHeader><DialogTitle>Tạo lại API Key?</DialogTitle>
        <DialogDescription>Key hiện tại của “{rotateItem?.name}” sẽ ngừng hoạt động ngay. Sau khi tạo lại, hãy cập nhật key mới tại ứng dụng đang sử dụng.</DialogDescription></DialogHeader>
      <DialogFooter><Button variant="outline" onClick={() => setRotateItem(null)}>Hủy</Button>
        <Button disabled={busy} onClick={() => void rotateKey()}><RotateCcw /> Tạo lại key</Button></DialogFooter>
    </DialogContent></Dialog>

    <Dialog open={Boolean(deleteItem)} onOpenChange={(value) => { if (!value) setDeleteItem(null); }}><DialogContent>
      <DialogHeader><DialogTitle>Xóa API Key vĩnh viễn?</DialogTitle>
        <DialogDescription>Key “{deleteItem?.name}” sẽ ngừng hoạt động ngay. Thay vào đó có thể nhấn vào trạng thái để tạm khóa.</DialogDescription></DialogHeader>
      <DialogFooter><Button variant="outline" onClick={() => setDeleteItem(null)}>Hủy</Button>
        <Button variant="destructive" disabled={busy} onClick={() => void doDelete()}><Trash2 /> Xóa vĩnh viễn</Button></DialogFooter>
    </DialogContent></Dialog>
  </div>;
}
