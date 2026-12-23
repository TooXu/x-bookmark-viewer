import { useState, useEffect, useRef } from "react";
import {
  CheckCircle2,
  AlertTriangle,
  AlertCircle,
  RefreshCw,
  Server,
  Clock,
  KeyRound,
} from "lucide-react";
import type { SyncStatusResponse } from "../lib/types";
import { formatMinute } from "../lib/utils";

function formatRelative(iso?: string): string {
  if (!iso) return "";
  const ms = Date.now() - new Date(iso).getTime();
  if (Number.isNaN(ms) || ms < 0) return "刚刚";
  const mins = Math.floor(ms / 60000);
  if (mins < 1) return "刚刚";
  if (mins < 60) return `${mins} 分钟前`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  return `${days} 天前`;
}

export function SyncStatusBadge() {
  const [data, setData] = useState<SyncStatusResponse | null>(null);
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let mounted = true;
    const load = () => {
      fetch("/api/sync-status")
        .then((r) => r.json())
        .then((d: SyncStatusResponse) => {
          if (mounted) setData(d);
        })
        .catch(() => {});
    };
    load();
    const timer = setInterval(load, 60_000);
    return () => {
      mounted = false;
      clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDocClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  if (!data || data.status === "unknown") return null;

  const isExpired = data.status === "cookie_expired";
  const isError = data.status === "error";
  const isRunning = data.status === "running";
  const isOk = data.status === "ok";

  const pillClass = isExpired
    ? "bg-red-50 border-red-200 text-red-700 hover:bg-red-100/80"
    : isError
      ? "bg-amber-50 border-amber-200 text-amber-800 hover:bg-amber-100/80"
      : isRunning
        ? "bg-blue-50 border-blue-200 text-blue-700 hover:bg-blue-100/80"
        : "bg-emerald-50/70 border-emerald-200/80 text-emerald-700 hover:bg-emerald-100/70";

  const pillLabel = isExpired
    ? "Cookie 已过期"
    : isError
      ? "同步异常"
      : isRunning
        ? "同步中…"
        : `已同步 · ${formatRelative(data.finishedAt || data.startedAt)}`;

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-haspopup="dialog"
        title="查看自动同步状态"
        className={`h-8 px-2.5 rounded-xl border text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/30 ${pillClass}`}
      >
        {isExpired ? (
          <AlertTriangle size={13} className="shrink-0" />
        ) : isError ? (
          <AlertCircle size={13} className="shrink-0" />
        ) : isRunning ? (
          <RefreshCw size={13} className="animate-spin shrink-0" />
        ) : (
          <CheckCircle2 size={13} className="shrink-0" />
        )}
        <span className="hidden sm:inline whitespace-nowrap">{pillLabel}</span>
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="自动同步状态详情"
          className="absolute right-0 mt-2 w-80 max-w-[calc(100vw-2rem)] rounded-2xl bg-white border border-slate-200/90 shadow-lg shadow-slate-900/10 p-4 z-30 animate-pop-in text-xs space-y-3"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-sm text-slate-900">自动同步状态</span>
            <span
              className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${
                isOk
                  ? "bg-emerald-50 text-emerald-700"
                  : isRunning
                    ? "bg-blue-50 text-blue-700"
                    : isExpired
                      ? "bg-red-50 text-red-700"
                      : "bg-amber-50 text-amber-800"
              }`}
            >
              {isOk ? "正常" : isRunning ? "运行中" : isExpired ? "Cookie 过期" : "异常"}
            </span>
          </div>

          {isExpired && (
            <div className="bg-red-50 border border-red-200/80 rounded-xl p-2.5 text-red-800 space-y-1 leading-relaxed">
              <p className="font-medium">VPS 定时同步因 X Cookie 失效已暂停</p>
              <p>
                请在 Mac 终端执行{" "}
                <code className="bg-red-100 px-1 py-0.5 rounded font-mono">x-cookies</code>{" "}
                刷新 Cookie（会自动同步到 VPS），下次定时任务即自动恢复。
              </p>
            </div>
          )}

          {isError && data.message && (
            <div className="bg-amber-50 border border-amber-200/80 rounded-xl p-2.5 text-amber-800 leading-relaxed">
              {data.message}
            </div>
          )}

          <div className="space-y-1.5 text-slate-600 tabular-nums">
            {data.finishedAt && (
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 text-slate-500">
                  <Clock size={12} /> 最近同步
                </span>
                <span className="font-medium text-slate-800">{formatMinute(data.finishedAt)}</span>
              </div>
            )}
            {data.host && (
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 text-slate-500">
                  <Server size={12} /> 同步节点
                </span>
                <span className="font-medium text-slate-800">{data.host}（每 6 小时）</span>
              </div>
            )}
            {data.afterCount != null && (
              <div className="flex items-center justify-between">
                <span className="text-slate-500">书签总数</span>
                <span className="font-medium text-slate-800">
                  {data.afterCount} 条
                  {typeof data.delta === "number" && data.delta > 0 && (
                    <span className="text-emerald-600 ml-1">(+{data.delta})</span>
                  )}
                </span>
              </div>
            )}
            {data.remoteOnly != null && (
              <div className="flex items-center justify-between">
                <span className="text-slate-500">漏抓校验</span>
                <span
                  className={
                    data.remoteOnly === 0
                      ? "font-medium text-emerald-600"
                      : "font-medium text-amber-700"
                  }
                >
                  {data.remoteOnly === 0 ? "完整无漏" : `缺失 ${data.remoteOnly} 条`}
                </span>
              </div>
            )}
            {data.cookieUpdatedAt && (
              <div className="flex items-center justify-between pt-1.5 border-t border-slate-100">
                <span className="inline-flex items-center gap-1.5 text-slate-500">
                  <KeyRound size={12} /> Cookie 更新
                </span>
                <span className="text-slate-600">{formatMinute(data.cookieUpdatedAt)}</span>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
