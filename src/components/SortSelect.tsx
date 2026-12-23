import { useState, useRef, useEffect } from "react";
import {
  Bookmark,
  Calendar,
  Heart,
  Flame,
  Sparkles,
  ChevronDown,
  Check,
} from "lucide-react";
import type { SortMode } from "../lib/types";

interface SortOption {
  value: SortMode;
  label: string;
  desc: string;
  icon: typeof Bookmark;
  requiresQuery?: boolean;
}

const OPTIONS: SortOption[] = [
  { value: "bookmarked", label: "按收藏时间", desc: "最近收藏排在最前", icon: Bookmark },
  { value: "posted", label: "按发布时间", desc: "按推文原文发布倒序", icon: Calendar },
  { value: "likes", label: "按点赞最多", desc: "按原文点赞数降序", icon: Heart },
  { value: "bookmarks", label: "按收藏热度", desc: "按全网 X 收藏数降序", icon: Flame },
  {
    value: "relevance",
    label: "按相关度",
    desc: "优先展示最匹配的书签",
    icon: Sparkles,
    requiresQuery: true,
  },
];

interface Props {
  value: SortMode;
  hasQuery: boolean;
  onChange: (value: SortMode) => void;
}

export function SortSelect({ value, hasQuery, onChange }: Props) {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);

  const visibleOptions = OPTIONS.filter((o) => !o.requiresQuery || hasQuery);
  const current = visibleOptions.find((o) => o.value === value) || visibleOptions[0];
  const CurrentIcon = current.icon;

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        setActiveIndex((i) => (i + 1) % visibleOptions.length);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setActiveIndex((i) => (i - 1 + visibleOptions.length) % visibleOptions.length);
      } else if (e.key === "Enter") {
        e.preventDefault();
        const picked = visibleOptions[activeIndex];
        if (picked) {
          onChange(picked.value);
          setOpen(false);
        }
      }
    };
    document.addEventListener("mousedown", onDocClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, activeIndex, visibleOptions, onChange]);

  const toggle = () => {
    if (!open) {
      const idx = visibleOptions.findIndex((o) => o.value === current.value);
      setActiveIndex(idx >= 0 ? idx : 0);
    }
    setOpen((o) => !o);
  };

  return (
    <div ref={rootRef} className="relative w-full sm:w-auto">
      <button
        type="button"
        onClick={toggle}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label="排序方式"
        className={`h-11 sm:h-10 w-full sm:w-[154px] px-3 rounded-xl border bg-white text-sm font-medium flex items-center justify-between gap-2 cursor-pointer transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/30 focus-visible:border-blue-500 ${
          open
            ? "border-blue-500 ring-2 ring-blue-500/20 text-slate-900"
            : "border-slate-200 text-slate-700 hover:border-slate-300 hover:bg-slate-50/80"
        }`}
      >
        <span className="flex items-center gap-2 truncate">
          <CurrentIcon size={15} className="text-blue-600 shrink-0" />
          <span className="truncate">{current.label}</span>
        </span>
        <ChevronDown
          size={15}
          className={`text-slate-400 shrink-0 transition-transform duration-150 ${
            open ? "rotate-180 text-blue-600" : ""
          }`}
        />
      </button>

      {open && (
        <div
          role="listbox"
          aria-label="选择排序方式"
          className="absolute right-0 mt-1.5 w-full sm:w-60 rounded-xl bg-white border border-slate-200/90 shadow-lg shadow-slate-900/5 p-1.5 z-30 animate-pop-in"
        >
          {visibleOptions.map((opt, idx) => {
            const Icon = opt.icon;
            const selected = opt.value === current.value;
            const focused = idx === activeIndex;
            return (
              <button
                key={opt.value}
                type="button"
                role="option"
                aria-selected={selected}
                onMouseEnter={() => setActiveIndex(idx)}
                onClick={() => {
                  onChange(opt.value);
                  setOpen(false);
                }}
                className={`w-full text-left px-2.5 py-2 rounded-lg flex items-center gap-2.5 cursor-pointer transition-colors duration-150 ${
                  selected
                    ? "bg-blue-50 text-blue-700"
                    : focused
                      ? "bg-slate-100 text-slate-900"
                      : "text-slate-700 hover:bg-slate-50"
                }`}
              >
                <Icon
                  size={15}
                  className={selected ? "text-blue-600 shrink-0" : "text-slate-400 shrink-0"}
                />
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-medium leading-tight">{opt.label}</div>
                  <div className="text-[11px] text-slate-500 mt-0.5 truncate">{opt.desc}</div>
                </div>
                {selected && <Check size={14} className="text-blue-600 shrink-0" />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
