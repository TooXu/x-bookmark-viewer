import { useState } from "react";
import { Bookmark, Heart, HardDrive } from "lucide-react";
import type { DateFieldMode, StatsResponse } from "../lib/types";
import { fmtNum } from "../lib/utils";
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, Cell } from "recharts";

interface Props {
  stats: StatsResponse;
}

const COLORS = ["#0969da", "#1a7f37", "#bf3989", "#8250df", "#cf222e", "#d4a72c", "#6e7781"];

export function StatsPanel({ stats }: Props) {
  const [dateMode, setDateMode] = useState<DateFieldMode>("bookmarked");

  const activeByDate =
    dateMode === "posted"
      ? (stats.byPostedDate || stats.byDate)
      : (stats.byBookmarkedDate || stats.byDate);

  const dateData = Object.entries(activeByDate)
    .slice(-30)
    .map(([date, count]) => ({ date, count }));

  const domainData = stats.byDomain.slice(0, 12).map(([name, count]) => ({ name, count }));

  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
      {/* Overview */}
      <div className="bg-white border border-slate-200/90 rounded-2xl p-5 shadow-xs">
        <h3 className="text-xs font-semibold text-slate-500 uppercase tracking-wide mb-3">Overview</h3>
        <div className="flex items-center gap-3">
          <Bookmark size={28} className="text-blue-600" />
          <div>
            <div className="text-3xl font-bold text-slate-900 tabular-nums">{stats.total}</div>
            <div className="text-sm text-slate-500">bookmarks</div>
          </div>
        </div>
        <div className="mt-3 flex items-center gap-2 text-sm text-slate-500 tabular-nums">
          <Heart size={14} className="text-red-500" />
          {fmtNum(stats.totalLikes)} total likes
        </div>
      </div>

      {/* Top Authors */}
      <div className="bg-white border border-slate-200/90 rounded-2xl p-5 shadow-xs">
        <h3 className="text-xs font-semibold text-slate-500 uppercase tracking-wide mb-3">Top Authors</h3>
        <div className="space-y-1">
          {stats.byAuthor.slice(0, 10).map(([author, count]) => (
            <div
              key={author}
              className="flex justify-between text-sm py-0.5 border-b border-slate-100 last:border-0"
            >
              <span className="text-slate-700 truncate flex-1 mr-2">{author}</span>
              <span className="font-semibold text-slate-500 tabular-nums">{count}</span>
            </div>
          ))}
        </div>
      </div>

      {/* By Date */}
      <div className="bg-white border border-slate-200/90 rounded-2xl p-5 shadow-xs">
        <div className="flex items-center justify-between mb-3">
          <h3 className="text-xs font-semibold text-slate-500 uppercase tracking-wide">
            By Date (last 30 days)
          </h3>
          <div className="inline-flex rounded-lg bg-slate-100 text-xs p-0.5">
            <button
              type="button"
              onClick={() => setDateMode("bookmarked")}
              className={`px-2 py-0.5 rounded-md cursor-pointer transition-colors ${
                dateMode === "bookmarked"
                  ? "bg-white text-blue-700 font-medium shadow-xs"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              收藏日期
            </button>
            <button
              type="button"
              onClick={() => setDateMode("posted")}
              className={`px-2 py-0.5 rounded-md cursor-pointer transition-colors ${
                dateMode === "posted"
                  ? "bg-white text-blue-700 font-medium shadow-xs"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              发布日期
            </button>
          </div>
        </div>
        {dateData.length > 0 ? (
          <ResponsiveContainer width="100%" height={200}>
            <BarChart data={dateData}>
              <XAxis dataKey="date" tick={{ fontSize: 10 }} angle={-45} textAnchor="end" height={60} />
              <YAxis tick={{ fontSize: 10 }} width={30} />
              <Tooltip />
              <Bar dataKey="count" fill="#2563eb" radius={[3, 3, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        ) : (
          <div className="text-slate-400 text-sm text-center py-10">No data</div>
        )}
      </div>

      {/* By Domain */}
      <div className="bg-white border border-slate-200/90 rounded-2xl p-5 shadow-xs">
        <h3 className="text-xs font-semibold text-slate-500 uppercase tracking-wide mb-3">Top Domains</h3>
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
          <div className="text-slate-400 text-sm text-center py-10">No data</div>
        )}
      </div>

      {/* Local Cache & Media Coverage */}
      {stats.cacheStats && (
        <div className="bg-white border border-slate-200/90 rounded-2xl p-5 shadow-xs md:col-span-2">
          <h3 className="text-xs font-semibold text-slate-500 uppercase tracking-wide mb-3 flex items-center gap-1.5">
            <HardDrive size={14} className="text-blue-600" />
            本地缓存与媒体覆盖
          </h3>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-sm tabular-nums">
            <div className="bg-slate-50 border border-slate-100 rounded-xl p-3">
              <div className="text-xs text-slate-500 mb-1">X 长文缓存</div>
              <div className="text-lg font-semibold text-slate-900">
                {stats.cacheStats.cachedArticles}
                <span className="text-xs font-normal text-slate-400">
                  {" "}
                  / {stats.cacheStats.totalArticles}
                </span>
              </div>
            </div>
            <div className="bg-slate-50 border border-slate-100 rounded-xl p-3">
              <div className="text-xs text-slate-500 mb-1">外链预览缓存</div>
              <div className="text-lg font-semibold text-slate-900">
                {stats.cacheStats.cachedPreviews}
                <span className="text-xs font-normal text-slate-400"> 条</span>
              </div>
            </div>
            <div className="bg-slate-50 border border-slate-100 rounded-xl p-3">
              <div className="text-xs text-slate-500 mb-1">本地图片优先</div>
              <div className="text-lg font-semibold text-slate-900">
                {stats.cacheStats.localMediaMatched}
                <span className="text-xs font-normal text-slate-400">
                  {" "}
                  / {stats.cacheStats.totalMedia}
                </span>
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">
                头像命中 {stats.cacheStats.localAvatarsMatched} / {stats.total}
              </div>
            </div>
            <div className="bg-slate-50 border border-slate-100 rounded-xl p-3">
              <div className="text-xs text-slate-500 mb-1">本地可播视频</div>
              <div className="text-lg font-semibold text-slate-900">
                {stats.cacheStats.localVideoBookmarks}
                <span className="text-xs font-normal text-slate-400"> 条</span>
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">
                共 {stats.cacheStats.localMediaFiles} 个本地文件
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
