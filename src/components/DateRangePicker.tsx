import { useState, useRef, useEffect, useMemo } from "react";
import { Calendar, ChevronDown, X } from "lucide-react";
import type { DateFieldMode } from "../lib/types";

interface Props {
  from: string;
  to: string;
  dateField: DateFieldMode;
  onChange: (patch: { from?: string; to?: string; dateField?: DateFieldMode }) => void;
}

function formatLocalDate(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function todayStr(): string {
  return formatLocalDate(new Date());
}

function daysAgo(n: number): string {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return formatLocalDate(d);
}

function weekStart(): string {
  const d = new Date();
  d.setDate(d.getDate() - d.getDay() + (d.getDay() === 0 ? -6 : 1));
  return formatLocalDate(d);
}

function monthStart(): string {
  const d = new Date();
  d.setDate(1);
  return formatLocalDate(d);
}

type Preset = { label: string; from: string; to: string };

export function DateRangePicker({ from, to, dateField, onChange }: Props) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  const presets: Preset[] = useMemo(
    () => [
      { label: "今天", from: todayStr(), to: todayStr() },
      { label: "近 7 天", from: daysAgo(7), to: todayStr() },
      { label: "本周", from: weekStart(), to: todayStr() },
      { label: "本月", from: monthStart(), to: todayStr() },
      { label: "近 30 天", from: daysAgo(30), to: todayStr() },
      { label: "近半年", from: daysAgo(180), to: todayStr() },
    ],
    []
  );

  const activePreset = presets.find((p) => p.from === from && p.to === to);
  const hasRange = Boolean(from || to);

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

  const dimLabel = dateField === "posted" ? "发布" : "收藏";
  const summary = hasRange
    ? activePreset
      ? `${dimLabel} · ${activePreset.label}`
      : `${dimLabel} · ${from ? from.slice(5) : "最早"} ~ ${to ? to.slice(5) : "至今"}`
    : "时间范围";

  return (
    <div ref={rootRef} className="relative">
      <div
        className={`h-10 sm:h-9 w-full sm:w-auto rounded-xl border inline-flex items-center justify-between sm:justify-start transition-colors duration-150 ${
          hasRange
            ? "bg-blue-50 border-blue-200 text-blue-700"
            : open
              ? "bg-white border-blue-500 ring-2 ring-blue-500/20 text-slate-900"
              : "bg-white border-slate-200 text-slate-700 hover:border-slate-300 hover:bg-slate-50"
        }`}
      >
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          aria-haspopup="dialog"
          className="h-full px-3 flex items-center gap-1.5 text-xs font-medium cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/30 rounded-xl"
        >
          <Calendar size={14} className={hasRange || open ? "text-blue-600" : "text-slate-400"} />
          <span className="tabular-nums whitespace-nowrap">{summary}</span>
          {!hasRange && (
            <ChevronDown
              size={13}
              className={`text-slate-400 transition-transform duration-150 ${open ? "rotate-180 text-blue-600" : ""}`}
            />
          )}
        </button>
        {hasRange && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onChange({ from: "", to: "" });
            }}
            aria-label="清除时间范围"
            className="pr-2 pl-0.5 h-full flex items-center text-blue-500 hover:text-blue-800 cursor-pointer"
          >
            <X size={13} />
          </button>
        )}
      </div>

      {open && (
        <div
          role="dialog"
          aria-label="选择时间范围"
          className="absolute left-0 sm:left-auto sm:right-0 mt-1.5 w-[min(312px,calc(100vw-2rem))] rounded-xl bg-white border border-slate-200/90 shadow-lg shadow-slate-900/5 p-3.5 z-30 space-y-3 animate-pop-in"
        >
          {/* Date dimension switch */}
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-600">筛选维度</span>
            <div className="inline-flex rounded-lg bg-slate-100 p-0.5 text-xs">
              <button
                type="button"
                onClick={() => onChange({ dateField: "bookmarked" })}
                className={`px-2.5 py-1 rounded-md font-medium cursor-pointer transition-colors ${
                  dateField === "bookmarked"
                    ? "bg-white text-blue-700 shadow-xs"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                按收藏日期
              </button>
              <button
                type="button"
                onClick={() => onChange({ dateField: "posted" })}
                className={`px-2.5 py-1 rounded-md font-medium cursor-pointer transition-colors ${
                  dateField === "posted"
                    ? "bg-white text-blue-700 shadow-xs"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                按发布日期
              </button>
            </div>
          </div>

          {/* Quick presets */}
          <div>
            <div className="text-[11px] font-medium text-slate-500 mb-1.5">快捷区间</div>
            <div className="grid grid-cols-3 gap-1.5">
              {presets.map((p) => {
                const active = activePreset?.label === p.label;
                return (
                  <button
                    key={p.label}
                    type="button"
                    onClick={() => onChange({ from: p.from, to: p.to })}
                    className={`h-8 rounded-lg text-xs font-medium border cursor-pointer transition-colors duration-150 ${
                      active
                        ? "bg-blue-600 border-blue-600 text-white"
                        : "bg-slate-50/70 border-slate-200 text-slate-700 hover:bg-slate-100 hover:border-slate-300"
                    }`}
                  >
                    {p.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Custom inputs */}
          <div className="space-y-1.5 pt-1 border-t border-slate-100">
            <div className="text-[11px] font-medium text-slate-500">自定义区间</div>
            <div className="grid grid-cols-2 gap-2">
              <label className="block">
                <span className="block text-[11px] text-slate-500 mb-1">开始日期</span>
                <input
                  type="date"
                  value={from}
                  onChange={(e) => onChange({ from: e.target.value })}
                  className="w-full h-10 sm:h-9 px-2 rounded-lg border border-slate-200 bg-white text-base sm:text-xs text-slate-900 tabular-nums focus:outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20"
                />
              </label>
              <label className="block">
                <span className="block text-[11px] text-slate-500 mb-1">结束日期</span>
                <input
                  type="date"
                  value={to}
                  onChange={(e) => onChange({ to: e.target.value })}
                  className="w-full h-10 sm:h-9 px-2 rounded-lg border border-slate-200 bg-white text-base sm:text-xs text-slate-900 tabular-nums focus:outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20"
                />
              </label>
            </div>
          </div>

          {/* Footer actions */}
          <div className="flex items-center justify-between pt-1.5 border-t border-slate-100">
            <button
              type="button"
              disabled={!hasRange}
              onClick={() => onChange({ from: "", to: "" })}
              className="text-xs text-slate-500 hover:text-slate-900 disabled:opacity-40 cursor-pointer disabled:cursor-default"
            >
              清空日期
            </button>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="px-3 py-1 rounded-lg bg-slate-900 text-white text-xs font-medium hover:bg-slate-800 cursor-pointer transition-colors"
            >
              完成
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
