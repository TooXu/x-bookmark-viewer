import { useState, useEffect, useRef, useCallback } from "react";
import {
  CheckCircle2,
  AlertTriangle,
  AlertCircle,
  RefreshCw,
  Server,
  Clock,
  KeyRound,
  ShieldCheck,
} from "lucide-react";
import type { SyncStatusResponse, SyncTriggerResponse } from "../lib/types";
import { formatMinute } from "../lib/utils";

interface Props {
  onSyncComplete?: (data: SyncStatusResponse) => void;
}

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

function computeElapsedSeconds(startedAt: string | undefined, nowMs: number): number {
  if (!startedAt) return 0;
  const ms = nowMs - new Date(startedAt).getTime();
  if (Number.isNaN(ms) || ms < 0) return 0;
  return Math.floor(ms / 1000);
}

export function SyncStatusBadge({ onSyncComplete }: Props) {
  const [data, setData] = useState<SyncStatusResponse | null>(null);
  const [open, setOpen] = useState(false);
  const [triggering, setTriggering] = useState(false);
  const [triggerError, setTriggerError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const rootRef = useRef<HTMLDivElement>(null);
  const initializedRef = useRef(false);
  const wasRunningRef = useRef(false);
  const prevFinishedAtRef = useRef<string | undefined>(undefined);
  const userTriggeredRef = useRef(false);
  const onSyncCompleteRef = useRef(onSyncComplete);

  useEffect(() => {
    onSyncCompleteRef.current = onSyncComplete;
  }, [onSyncComplete]);

  const applyStatus = useCallback((next: SyncStatusResponse) => {
    setData(next);

    if (!initializedRef.current) {
      initializedRef.current = true;
      wasRunningRef.current = next.status === "running";
      prevFinishedAtRef.current = next.finishedAt;
      return;
    }

    const justFinishedRunning = wasRunningRef.current && next.status !== "running";
    const backgroundSyncUpdated =
      !wasRunningRef.current &&
      next.status === "ok" &&
      Boolean(next.finishedAt) &&
      Boolean(prevFinishedAtRef.current) &&
      next.finishedAt !== prevFinishedAtRef.current;

    if (justFinishedRunning || backgroundSyncUpdated) {
      if (next.status === "ok") {
        onSyncCompleteRef.current?.(next);
        if (userTriggeredRef.current) {
          if (typeof next.delta === "number" && next.delta > 0) {
            setToast(`同步完成，新增 ${next.delta} 条书签`);
          } else if (typeof next.delta === "number" && next.delta === 0) {
            setToast("已是最新，暂无新增书签");
          } else {
            setToast("同步完成");
          }
        }
      } else if (
        justFinishedRunning &&
        (next.status === "cookie_expired" || next.status === "error") &&
        userTriggeredRef.current
      ) {
        setOpen(true);
      }
      userTriggeredRef.current = false;
    }

    wasRunningRef.current = next.status === "running";
    if (next.finishedAt) {
      prevFinishedAtRef.current = next.finishedAt;
    }
  }, []);

  const fetchStatus = useCallback(async () => {
    try {
      const res = await fetch("/api/sync-status");
      if (!res.ok) return;
      const payload = (await res.json()) as SyncStatusResponse;
      applyStatus(payload);
    } catch {
      // Ignore transient polling failures
    }
  }, [applyStatus]);

  const isRunning = triggering || data?.status === "running";
  const elapsedSec = isRunning ? computeElapsedSeconds(data?.startedAt, nowMs) : 0;

  // Poll faster (2s) while syncing, relax to 60s when idle
  useEffect(() => {
    let active = true;
    const poll = () => {
      fetch("/api/sync-status")
        .then((res) => (res.ok ? (res.json() as Promise<SyncStatusResponse>) : null))
        .then((payload) => {
          if (active && payload) applyStatus(payload);
        })
        .catch(() => {
          // Ignore transient polling failures
        });
    };
    poll();
    const intervalMs = isRunning ? 2_000 : 60_000;
    const timer = setInterval(poll, intervalMs);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [isRunning, applyStatus]);

  // Refresh status immediately when returning to the tab
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible") {
        void fetchStatus();
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [fetchStatus]);

  // Tick live elapsed clock while running
  useEffect(() => {
    if (!isRunning) return;
    const timer = setInterval(() => setNowMs(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [isRunning]);

  // Auto-dismiss completion toast
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 4_500);
    return () => clearTimeout(timer);
  }, [toast]);

  // Close popover on outside click / Escape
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

  const handleTriggerSync = useCallback(
    async (mode: "quick" | "full" = "quick") => {
      if (triggering || data?.status === "running") return;
      setTriggerError(null);
      setToast(null);
      setTriggering(true);
      userTriggeredRef.current = true;

      try {
        const res = await fetch("/api/sync-status/trigger", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ mode }),
        });
        const payload = (await res.json().catch(() => ({}))) as SyncTriggerResponse;

        if (!res.ok) {
          userTriggeredRef.current = false;
          setTriggerError(payload.error || `触发同步失败 (HTTP ${res.status})`);
          setOpen(true);
          return;
        }

        if (payload.syncStatus) {
          wasRunningRef.current = true;
          setData(payload.syncStatus);
        } else {
          wasRunningRef.current = true;
          setData((prev) => ({
            ...(prev || { cookieFileExists: true, cookieUpdatedAt: null, canTriggerSync: true }),
            status: "running",
            startedAt: new Date().toISOString(),
            message: mode === "full" ? "正在启动完整校验同步…" : "正在启动立即同步…",
          }));
        }
      } catch {
        userTriggeredRef.current = false;
        setTriggerError("网络异常，未能触发同步");
        setOpen(true);
      } finally {
        setTriggering(false);
      }
    },
    [triggering, data?.status]
  );

  if (!data) return null;
  const canTrigger = data.canTriggerSync !== false;
  if (data.status === "unknown" && !canTrigger) return null;

  const isExpired = data.status === "cookie_expired";
  const isError = data.status === "error";
  const isOk = data.status === "ok";
  const isUnknown = data.status === "unknown";

  const wrapperBorderClass = isRunning
    ? "border-blue-200 bg-blue-50"
    : isExpired
      ? "border-red-200 bg-red-50"
      : isError
        ? "border-amber-200 bg-amber-50"
        : isUnknown
          ? "border-slate-200/90 bg-white"
          : "border-emerald-200/80 bg-emerald-50/70";

  const statusBtnClass = isExpired
    ? "text-red-700 hover:bg-red-100/80"
    : isError
      ? "text-amber-800 hover:bg-amber-100/80"
      : isRunning
        ? "text-blue-700 hover:bg-blue-100/80"
        : "text-emerald-700 hover:bg-emerald-100/70";

  const dividerClass = isExpired
    ? "bg-red-200/90"
    : isError
      ? "bg-amber-200/90"
      : "bg-emerald-200/90";

  const pillLabel = isExpired
    ? "Cookie 已过期"
    : isError
      ? "同步异常"
      : isRunning
        ? "同步中…"
        : `已同步 · ${formatRelative(data.finishedAt || data.startedAt)}`;

  return (
    <div ref={rootRef} className="relative">
      {isUnknown ? (
        <button
          type="button"
          onClick={() => handleTriggerSync("quick")}
          disabled={isRunning}
          aria-label="立即同步"
          title="立即同步最新书签"
          className="h-8 px-2 sm:px-2.5 rounded-xl border border-slate-200/90 bg-white text-slate-700 hover:border-blue-300 hover:bg-blue-50/70 hover:text-blue-700 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/30 disabled:opacity-60 disabled:cursor-wait"
        >
          <RefreshCw size={13} className={`shrink-0 ${isRunning ? "animate-spin" : ""}`} />
          <span className="hidden sm:inline whitespace-nowrap">
            {isRunning ? "同步中…" : "立即同步"}
          </span>
        </button>
      ) : (
        <div
          className={`inline-flex items-center h-8 rounded-xl border text-xs font-medium overflow-hidden transition-colors duration-150 ${wrapperBorderClass}`}
        >
          <button
            type="button"
            onClick={() => setOpen((o) => !o)}
            aria-expanded={open}
            aria-haspopup="dialog"
            title={isRunning ? data.message || "查看同步进度" : "查看自动同步状态"}
            className={`h-full px-2 sm:px-2.5 inline-flex items-center gap-1.5 cursor-pointer transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-500/30 ${statusBtnClass}`}
          >
            {isRunning ? (
              <RefreshCw size={13} className="animate-spin shrink-0" />
            ) : isExpired ? (
              <AlertTriangle size={13} className="shrink-0" />
            ) : isError ? (
              <AlertCircle size={13} className="shrink-0" />
            ) : (
              <CheckCircle2 size={13} className="shrink-0" />
            )}
            <span className="hidden sm:inline whitespace-nowrap">{pillLabel}</span>
          </button>

          {canTrigger && !isRunning && (
            <>
              <span aria-hidden="true" className={`w-px h-4 shrink-0 ${dividerClass}`} />
              <button
                type="button"
                onClick={() => handleTriggerSync("quick")}
                aria-label="立即同步"
                title="立即同步最新书签"
                className="h-full px-2 sm:px-2.5 bg-white/85 hover:bg-blue-50 text-slate-700 hover:text-blue-700 inline-flex items-center gap-1 cursor-pointer transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-500/30"
              >
                <RefreshCw size={12.5} className="shrink-0" />
                <span className="hidden sm:inline whitespace-nowrap">立即同步</span>
              </button>
            </>
          )}
        </div>
      )}

      {/* Completion Toast */}
      {toast && !open && (
        <div
          role="status"
          aria-live="polite"
          className="absolute right-0 mt-2 px-3 py-1.5 rounded-xl bg-emerald-600 text-white text-xs font-medium shadow-md shadow-emerald-900/15 inline-flex items-center gap-1.5 whitespace-nowrap z-30 animate-pop-in"
        >
          <CheckCircle2 size={13} className="shrink-0" />
          <span>{toast}</span>
        </div>
      )}

      {/* Details Popover */}
      {open && (
        <div
          role="dialog"
          aria-label="自动同步状态详情"
          className="absolute right-0 mt-2 w-80 max-w-[calc(100vw-2rem)] rounded-2xl bg-white border border-slate-200/90 shadow-lg shadow-slate-900/10 p-4 z-30 animate-pop-in text-xs space-y-3"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-sm text-slate-900">同步状态</span>
            <span
              className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${
                isRunning
                  ? "bg-blue-50 text-blue-700"
                  : isOk
                    ? "bg-emerald-50 text-emerald-700"
                    : isExpired
                      ? "bg-red-50 text-red-700"
                      : "bg-amber-50 text-amber-800"
              }`}
            >
              {isRunning ? "同步中" : isOk ? "正常" : isExpired ? "Cookie 过期" : "异常"}
            </span>
          </div>

          {isRunning && (
            <div className="bg-blue-50 border border-blue-200/80 rounded-xl p-2.5 text-blue-800 flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 font-medium min-w-0">
                <RefreshCw size={13} className="animate-spin shrink-0" />
                <span className="truncate">{data.message || "正在同步 X 书签…"}</span>
              </span>
              {elapsedSec > 0 && (
                <span className="text-[11px] text-blue-600 tabular-nums shrink-0">
                  {elapsedSec}s
                </span>
              )}
            </div>
          )}

          {triggerError && (
            <div className="bg-red-50 border border-red-200/80 rounded-xl p-2.5 text-red-800 leading-relaxed">
              {triggerError}
            </div>
          )}

          {toast && (
            <div className="bg-emerald-50 border border-emerald-200/80 rounded-xl p-2.5 text-emerald-800 inline-flex items-center gap-1.5 w-full font-medium">
              <CheckCircle2 size={13} className="shrink-0" />
              <span>{toast}</span>
            </div>
          )}

          {isExpired && !isRunning && (
            <div className="bg-red-50 border border-red-200/80 rounded-xl p-2.5 text-red-800 space-y-1 leading-relaxed">
              <p className="font-medium">定时同步因 X Cookie 失效已暂停</p>
              <p>
                请在 Mac 终端执行{" "}
                <code className="bg-red-100 px-1 py-0.5 rounded font-mono">x-cookies</code>{" "}
                刷新 Cookie（会自动同步到 VPS），随后点击下方“立即同步”即可恢复。
              </p>
            </div>
          )}

          {isError && !isRunning && data.message && (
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
                <span className="font-medium text-slate-800">
                  {data.host === "VPS" ? "VPS（每 6 小时）" : data.host}
                </span>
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

          {canTrigger && (
            <div className="pt-2 border-t border-slate-100 flex items-center gap-2">
              <button
                type="button"
                onClick={() => handleTriggerSync("quick")}
                disabled={isRunning}
                className="flex-1 h-8 px-3 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors disabled:opacity-60 disabled:cursor-wait focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/30"
              >
                <RefreshCw size={12.5} className={isRunning ? "animate-spin" : ""} />
                <span>{isRunning ? "同步中…" : "立即同步"}</span>
              </button>
              <button
                type="button"
                onClick={() => handleTriggerSync("full")}
                disabled={isRunning}
                title="执行全量远端漏抓校验与补抓（约 35 秒）"
                className="h-8 px-2.5 rounded-xl bg-slate-100 hover:bg-slate-200/80 text-slate-700 text-xs font-medium inline-flex items-center gap-1 cursor-pointer transition-colors disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/30 shrink-0"
              >
                <ShieldCheck size={13} />
                <span>完整校验</span>
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
