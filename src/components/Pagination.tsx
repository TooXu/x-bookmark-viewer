import { ChevronLeft, ChevronRight } from "lucide-react";

interface Props {
  page: number;
  totalPages: number;
  onPage: (p: number) => void;
}

export function Pagination({ page, totalPages, onPage }: Props) {
  if (totalPages <= 1) return null;

  const pages: (number | "...")[] = [];
  for (let p = 1; p <= totalPages; p++) {
    if (p === 1 || p === totalPages || Math.abs(p - page) <= 2) {
      pages.push(p);
    } else if (pages[pages.length - 1] !== "...") {
      pages.push("...");
    }
  }

  return (
    <nav aria-label="分页导航" className="flex justify-center items-center gap-1.5 py-6">
      <button
        type="button"
        disabled={page <= 1}
        onClick={() => onPage(page - 1)}
        className="h-10 sm:h-9 flex items-center gap-1 px-3.5 sm:px-3 text-sm border border-slate-200 bg-white text-slate-700 rounded-xl disabled:opacity-35 hover:bg-slate-50 hover:border-slate-300 cursor-pointer disabled:cursor-default transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/30"
      >
        <ChevronLeft size={15} /> 上一页
      </button>

      {/* Mobile compact page indicator */}
      <span className="sm:hidden px-3 text-xs font-medium text-slate-600 tabular-nums">
        第 {page} / {totalPages} 页
      </span>

      {/* Desktop full page list */}
      <div className="hidden sm:flex items-center gap-1.5">
        {pages.map((p, i) =>
          p === "..." ? (
            <span key={`dot-${i}`} className="px-2 py-1.5 text-slate-400 text-sm select-none">
              …
            </span>
          ) : (
            <button
              key={p}
              type="button"
              aria-current={p === page ? "page" : undefined}
              onClick={() => onPage(p)}
              className={`h-9 min-w-[36px] px-2.5 text-sm border rounded-xl tabular-nums cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/30 ${
                p === page
                  ? "bg-blue-600 border-blue-600 text-white font-semibold shadow-xs"
                  : "bg-white border-slate-200 text-slate-700 hover:bg-slate-50 hover:border-slate-300"
              }`}
            >
              {p}
            </button>
          )
        )}
      </div>

      <button
        type="button"
        disabled={page >= totalPages}
        onClick={() => onPage(page + 1)}
        className="h-10 sm:h-9 flex items-center gap-1 px-3.5 sm:px-3 text-sm border border-slate-200 bg-white text-slate-700 rounded-xl disabled:opacity-35 hover:bg-slate-50 hover:border-slate-300 cursor-pointer disabled:cursor-default transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/30"
      >
        下一页 <ChevronRight size={15} />
      </button>
    </nav>
  );
}
