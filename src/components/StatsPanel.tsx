import { Bookmark, Heart } from "lucide-react";
import type { StatsResponse } from "../lib/types";
import { fmtNum } from "../lib/utils";
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, Cell } from "recharts";

interface Props {
  stats: StatsResponse;
}

const COLORS = ["#0969da", "#1a7f37", "#bf3989", "#8250df", "#cf222e", "#d4a72c", "#6e7781"];

export function StatsPanel({ stats }: Props) {
  const dateData = Object.entries(stats.byDate)
    .slice(-30)
    .map(([date, count]) => ({ date, count }));

  const domainData = stats.byDomain.slice(0, 12).map(([name, count]) => ({ name, count }));

  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
      {/* Overview */}
      <div className="bg-white border border-gray-200 rounded-lg p-5 shadow-sm">
        <h3 className="text-xs font-semibold text-gray-400 uppercase tracking-wide mb-3">Overview</h3>
        <div className="flex items-center gap-3">
          <Bookmark size={28} className="text-blue-600" />
          <div>
            <div className="text-3xl font-bold">{stats.total}</div>
            <div className="text-sm text-gray-500">bookmarks</div>
          </div>
        </div>
        <div className="mt-3 flex items-center gap-2 text-sm text-gray-500">
          <Heart size={14} className="text-red-500" />
          {fmtNum(stats.totalLikes)} total likes
        </div>
      </div>

      {/* Top Authors */}
      <div className="bg-white border border-gray-200 rounded-lg p-5 shadow-sm">
        <h3 className="text-xs font-semibold text-gray-400 uppercase tracking-wide mb-3">Top Authors</h3>
        <div className="space-y-1">
          {stats.byAuthor.slice(0, 10).map(([author, count], i) => (
            <div key={author} className="flex justify-between text-sm py-0.5 border-b border-gray-100 last:border-0">
              <span className="text-gray-700 truncate flex-1 mr-2">{author}</span>
              <span className="font-semibold text-gray-500">{count}</span>
            </div>
          ))}
        </div>
      </div>

      {/* By Date */}
      <div className="bg-white border border-gray-200 rounded-lg p-5 shadow-sm">
        <h3 className="text-xs font-semibold text-gray-400 uppercase tracking-wide mb-3">By Date (last 30 days)</h3>
        {dateData.length > 0 ? (
          <ResponsiveContainer width="100%" height={200}>
            <BarChart data={dateData}>
              <XAxis dataKey="date" tick={{ fontSize: 10 }} angle={-45} textAnchor="end" height={60} />
              <YAxis tick={{ fontSize: 10 }} width={30} />
              <Tooltip />
              <Bar dataKey="count" fill="#0969da" radius={[3, 3, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        ) : (
          <div className="text-gray-400 text-sm text-center py-10">No data</div>
        )}
      </div>

      {/* By Domain */}
      <div className="bg-white border border-gray-200 rounded-lg p-5 shadow-sm">
        <h3 className="text-xs font-semibold text-gray-400 uppercase tracking-wide mb-3">Top Domains</h3>
        {domainData.length > 0 ? (
          <ResponsiveContainer width="100%" height={200}>
            <BarChart data={domainData} layout="vertical">
              <XAxis type="number" tick={{ fontSize: 10 }} />
              <YAxis dataKey="name" type="category" tick={{ fontSize: 10 }} width={100} />
              <Tooltip />
              <Bar dataKey="count" radius={[0, 3, 3, 0]}>
                {domainData.map((_, i) => (
                  <Cell key={i} fill={COLORS[i % COLORS.length]} />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        ) : (
          <div className="text-gray-400 text-sm text-center py-10">No data</div>
        )}
      </div>
    </div>
  );
}
