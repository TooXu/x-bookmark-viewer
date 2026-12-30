import { useState, useRef, useEffect, useMemo } from "react";
import { User, X, ChevronDown, Check } from "lucide-react";
import type { AuthorFacet } from "../lib/types";

interface Props {
  value: string;
  authors: AuthorFacet[];
  onChange: (author: string) => void;
}

export function AuthorCombobox({ value, authors, onChange }: Props) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const inputVal = draft ?? value;

  const suggestions = useMemo(() => {
    const q = inputVal.trim().toLowerCase().replace(/^@/, "");
    if (!q) return authors.slice(0, 12);
    return authors
      .filter(
        (a) =>
          a.handle.toLowerCase().includes(q) || a.name.toLowerCase().includes(q)
      )
      .slice(0, 12);
  }, [authors, inputVal]);

  const safeActiveIndex =
    suggestions.length > 0 ? Math.min(activeIndex, suggestions.length - 1) : 0;

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
        const trimmed = inputVal.trim().replace(/^@/, "");
        setDraft(null);
        if (trimmed !== value) onChange(trimmed);
      }
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, [open, inputVal, value, onChange]);

  const selectAuthor = (handle: string) => {
    setDraft(null);
    setActiveIndex(0);
    onChange(handle);
    setOpen(false);
  };

  const clear = (e: React.MouseEvent) => {
    e.stopPropagation();
    setDraft(null);
    setActiveIndex(0);
    onChange("");
    setOpen(false);
    inputRef.current?.focus();
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!open) {
        setActiveIndex(0);
        setOpen(true);
      } else if (suggestions.length > 0) {
        setActiveIndex((i) => (i + 1) % suggestions.length);
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (suggestions.length > 0) {
        setActiveIndex((i) => (i - 1 + suggestions.length) % suggestions.length);
      }
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (
        open &&
        suggestions[safeActiveIndex] &&
        inputVal.trim() !== suggestions[safeActiveIndex].handle
      ) {
        selectAuthor(suggestions[safeActiveIndex].handle);
      } else {
        const nextVal = inputVal.trim().replace(/^@/, "");
        setDraft(null);
        onChange(nextVal);
        setOpen(false);
      }
    } else if (e.key === "Escape") {
      setOpen(false);
      setDraft(null);
      setActiveIndex(0);
      inputRef.current?.blur();
    }
  };

  return (
    <div ref={rootRef} className="relative w-full sm:w-[192px]">
      <div
        className={`h-11 sm:h-10 rounded-xl border bg-white px-2.5 flex items-center gap-2 transition-colors duration-150 ${
          open
            ? "border-blue-500 ring-2 ring-blue-500/20"
            : value
              ? "border-blue-300 bg-blue-50/40"
              : "border-slate-200 hover:border-slate-300"
        }`}
      >
        <User
          size={15}
          className={value || open ? "text-blue-600 shrink-0" : "text-slate-400 shrink-0"}
        />
        <input
          ref={inputRef}
          type="text"
          role="combobox"
          aria-label="按作者筛选"
          aria-expanded={open}
          aria-autocomplete="list"
          placeholder="筛选作者..."
          value={inputVal}
          onFocus={() => {
            setActiveIndex(0);
            setOpen(true);
          }}
          onChange={(e) => {
            setDraft(e.target.value);
            setActiveIndex(0);
            setOpen(true);
            if (!e.target.value.trim()) {
              setDraft(null);
              onChange("");
            }
          }}
          onKeyDown={onKeyDown}
          className="w-full min-w-0 bg-transparent text-base sm:text-sm text-slate-900 placeholder:text-slate-400 outline-none"
        />
        {inputVal ? (
          <button
            type="button"
            onClick={clear}
            aria-label="清除作者筛选"
            className="p-0.5 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer transition-colors"
          >
            <X size={14} />
          </button>
        ) : (
          <button
            type="button"
            tabIndex={-1}
            aria-label="展开作者列表"
            onClick={() => {
              setActiveIndex(0);
              setOpen((o) => !o);
              inputRef.current?.focus();
            }}
            className="text-slate-400 hover:text-slate-600 cursor-pointer"
          >
            <ChevronDown
              size={14}
              className={`transition-transform duration-150 ${open ? "rotate-180 text-blue-600" : ""}`}
            />
          </button>
        )}
      </div>

      {open && (
        <div
          role="listbox"
          aria-label="作者建议"
          className="absolute right-0 sm:left-0 mt-1.5 w-full sm:w-72 max-h-72 overflow-y-auto rounded-xl bg-white border border-slate-200/90 shadow-lg shadow-slate-900/5 p-1.5 z-30 animate-pop-in"
        >
          <div className="px-2.5 py-1 text-[11px] font-medium text-slate-500 flex items-center justify-between">
            <span>{inputVal.trim() ? "匹配的作者" : "高频收藏作者"}</span>
            <span className="tabular-nums text-slate-400">{suggestions.length} 位</span>
          </div>
          {suggestions.length === 0 ? (
            <div className="px-2.5 py-4 text-xs text-slate-500 text-center">
              未找到匹配作者，按回车直接按关键字筛选
            </div>
          ) : (
            suggestions.map((a, idx) => {
              const selected = value.toLowerCase() === a.handle.toLowerCase();
              const focused = idx === safeActiveIndex;
              return (
                <button
                  key={a.handle}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    selectAuthor(a.handle);
                  }}
                  className={`w-full text-left px-2 py-1.5 rounded-lg flex items-center gap-2.5 cursor-pointer transition-colors duration-150 ${
                    selected
                      ? "bg-blue-50 text-blue-700"
                      : focused
                        ? "bg-slate-100 text-slate-900"
                        : "text-slate-700 hover:bg-slate-50"
                  }`}
                >
                  <img
                    src={a.avatar}
                    alt=""
                    className="w-6 h-6 rounded-full bg-slate-100 shrink-0 object-cover"
                    onError={(e) => {
                      (e.target as HTMLImageElement).style.visibility = "hidden";
                    }}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-medium truncate leading-tight">{a.name}</div>
                    <div className="text-[11px] text-slate-500 truncate">@{a.handle}</div>
                  </div>
                  <span className="text-[11px] font-medium tabular-nums px-1.5 py-0.5 rounded-md bg-slate-100 text-slate-600 shrink-0">
                    {a.count}
                  </span>
                  {selected && <Check size={13} className="text-blue-600 shrink-0" />}
                </button>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}
