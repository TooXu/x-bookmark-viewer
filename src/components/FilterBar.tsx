import { useMemo } from "react";
import { Search, Calendar, User } from "lucide-react";

interface Props {
  filters: { q: string; from: string; to: string; author: string };
  onChange: (f: Partial<Props["filters"]>) => void;
}

function todayStr(): string {
  return new Date().toISOString().slice(0, 10);
}

function daysAgo(n: number): string {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return d.toISOString().slice(0, 10);
}

function weekStart(): string {
  const d = new Date();
  d.setDate(d.getDate() - d.getDay() + (d.getDay() === 0 ? -6 : 1));
  return d.toISOString().slice(0, 10);
}

function monthStart(): string {
  return new Date().toISOString().slice(0, 8) + "01";
}

type Preset = { label: string; from: string; to: string };

export function FilterBar({ filters, onChange }: Props) {
  const presets: Preset[] = useMemo(() => [
    { label: "Today", from: todayStr(), to: todayStr() },
    { label: "Last 7 days", from: daysAgo(7), to: todayStr() },
    { label: "This week", from: weekStart(), to: todayStr() },
    { label: "This month", from: monthStart(), to: todayStr() },
    { label: "Last month", from: daysAgo(30), to: todayStr() },
  ], []);

  const activePreset = presets.find(p => p.from === filters.from && p.to === filters.to);

  return (
    <div className="px-6 py-3 bg-gray-50 border-b border-gray-200 space-y-2">
      {/* Search row */}
      <div className="flex gap-3 flex-wrap items-center">
        <div className="flex items-center gap-2 flex-1 min-w-[200px]">
          <Search size={16} className="text-gray-400 shrink-0" />
          <input
            type="search"
            placeholder="Search bookmarks..."
            value={filters.q}
            onChange={e => onChange({ q: e.target.value })}
            className="flex-1 bg-white border border-gray-300 rounded-md px-3 py-1.5 text-sm outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-200"
          />
        </div>
        <div className="flex items-center gap-2">
          <User size={14} className="text-gray-400" />
          <input
            type="text"
            placeholder="Author..."
            value={filters.author}
            onChange={e => onChange({ author: e.target.value })}
            className="bg-white border border-gray-300 rounded-md px-3 py-1.5 text-sm w-[140px] outline-none focus:border-blue-500"
          />
        </div>
      </div>

      {/* Date row: presets + custom range */}
      <div className="flex gap-2 flex-wrap items-center">
        <Calendar size={14} className="text-gray-400 shrink-0" />
        {presets.map(p => (
          <button
            key={p.label}
            onClick={() => onChange({ from: p.from, to: p.to })}
            className={`px-2.5 py-0.5 text-xs rounded-full border transition-colors ${
              activePreset?.label === p.label
                ? "bg-blue-50 border-blue-300 text-blue-700"
                : "border-gray-200 text-gray-500 hover:bg-gray-100"
            }`}
          >
            {p.label}
          </button>
        ))}
        <span className="text-gray-300 mx-1">|</span>
        <input
          type="date"
          value={filters.from}
          onChange={e => onChange({ from: e.target.value })}
          className="bg-white border border-gray-300 rounded-md px-2 py-1 text-xs w-[130px] outline-none focus:border-blue-500"
        />
        <span className="text-gray-400 text-xs">—</span>
        <input
          type="date"
          value={filters.to}
          onChange={e => onChange({ to: e.target.value })}
          className="bg-white border border-gray-300 rounded-md px-2 py-1 text-xs w-[130px] outline-none focus:border-blue-500"
        />
        {(filters.from || filters.to) && (
          <button
            onClick={() => onChange({ from: "", to: "" })}
            className="px-2 py-0.5 text-xs text-gray-400 hover:text-gray-600"
          >
            Clear dates
          </button>
        )}
      </div>
    </div>
  );
}
