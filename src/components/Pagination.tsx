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
    <div className="flex justify-center gap-1.5 py-6">
      <button
        disabled={page <= 1}
        onClick={() => onPage(page - 1)}
        className="flex items-center gap-1 px-3 py-1.5 text-sm border border-gray-300 rounded-md disabled:opacity-30 hover:bg-gray-100 transition-colors"
      >
        <ChevronLeft size={14} /> Prev
      </button>
      {pages.map((p, i) =>
        p === "..." ? (
          <span key={`dot-${i}`} className="px-2 py-1.5 text-gray-400 text-sm">...</span>
        ) : (
          <button
            key={p}
            onClick={() => onPage(p)}
            className={`px-3 py-1.5 text-sm border rounded-md transition-colors ${
              p === page
                ? "bg-blue-50 border-blue-300 text-blue-700 font-semibold"
                : "border-gray-300 hover:bg-gray-100"
            }`}
          >
            {p}
          </button>
        )
      )}
      <button
        disabled={page >= totalPages}
        onClick={() => onPage(page + 1)}
        className="flex items-center gap-1 px-3 py-1.5 text-sm border border-gray-300 rounded-md disabled:opacity-30 hover:bg-gray-100 transition-colors"
      >
        Next <ChevronRight size={14} />
      </button>
    </div>
  );
}
