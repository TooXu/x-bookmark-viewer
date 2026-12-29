import { useState, useEffect, useCallback, useMemo } from "react";
import {
  Brain,
  ArrowRight,
  GitBranch,
  Undo2,
  Bookmark,
  ExternalLink,
  Search,
  RefreshCw,
  Loader2,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  Sparkles,
  ThumbsUp,
  ThumbsDown,
  ChevronDown,
  ChevronUp,
} from "lucide-react";
import type {
  LearningDashboardResponse,
  LearningEntryItem,
  LearningHistoryItem,
} from "../lib/types";
import { formatMinute } from "../lib/utils";

interface Props {
  onJumpToBookmark: (tweetId: string) => void;
  onKnowledgeChanged?: () => void;
}

type SubTab = "decisions" | "aliases" | "feedback";
type EntryFilter = "all" | "active" | "caution" | "withdrawn";

const ACCEPTANCE_BADGE: Record<LearningEntryItem["acceptance"], { label: string; cls: string }> = {
  confirmed: { label: "已确认", cls: "bg-emerald-50 text-emerald-700 border-emerald-200" },
  rejected: { label: "已否定", cls: "bg-rose-50 text-rose-700 border-rose-200" },
  pending: { label: "待确认", cls: "bg-slate-100 text-slate-600 border-slate-200" },
};

const PRACTICE_BADGE: Record<LearningEntryItem["practice"], { label: string; cls: string }> = {
  succeeded: { label: "实践有效", cls: "bg-blue-50 text-blue-700 border-blue-200" },
  failed: { label: "实践失败", cls: "bg-rose-50 text-rose-700 border-rose-200" },
  untested: { label: "尚未实测", cls: "bg-amber-50 text-amber-800 border-amber-200" },
};

const EVIDENCE_LABEL: Record<LearningEntryItem["evidence"], string> = {
  verified: "已核实",
  supported: "有据支持",
  partially_supported: "部分支持",
  unverified: "个人陈述/待核",
};

const RELATION_BADGE: Record<"synonym" | "related" | "remedy", { label: string; cls: string }> = {
  synonym: { label: "同义词 (扩展)", cls: "bg-blue-50 text-blue-700 border-blue-200" },
  related: { label: "相关概念 (提示)", cls: "bg-slate-100 text-slate-700 border-slate-200" },
  remedy: { label: "处理手段 (提示)", cls: "bg-amber-50 text-amber-800 border-amber-200" },
};

export function KnowledgePanel({ onJumpToBookmark, onKnowledgeChanged }: Props) {
  const [data, setData] = useState<LearningDashboardResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [subTab, setSubTab] = useState<SubTab>("decisions");
  const [entryFilter, setEntryFilter] = useState<EntryFilter>("all");
  const [searchText, setSearchText] = useState("");

  // Version evolution drawer per knowledge_id
  const [openHistoryId, setOpenHistoryId] = useState<string | null>(null);
  const [historyCache, setHistoryCache] = useState<Record<string, LearningHistoryItem[]>>({});
  const [historyLoadingId, setHistoryLoadingId] = useState<string | null>(null);

  // Safe inline Undo dialog state (keyed by target_event_id)
  const [undoTargetId, setUndoTargetId] = useState<string | null>(null);
  const [undoReason, setUndoReason] = useState("");
  const [undoBusy, setUndoBusy] = useState(false);
  const [undoMessage, setUndoMessage] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const [reloadTick, setReloadTick] = useState(0);

  const requestReload = useCallback(() => {
    setLoading(true);
    setError(null);
    setReloadTick((t) => t + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/learning/overview")
      .then((r) => r.json().then((json) => ({ ok: r.ok, json })))
      .then(({ ok, json }) => {
        if (cancelled) return;
        if (!ok || !json.ok) {
          setError(json.message || "无法加载知识决策视图");
          return;
        }
        setData(json as LearningDashboardResponse);
      })
      .catch(() => {
        if (!cancelled) setError("网络错误，无法连接知识库接口");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [reloadTick]);

  const toggleEvolution = async (kid: string) => {
    if (openHistoryId === kid) {
      setOpenHistoryId(null);
      return;
    }
    setOpenHistoryId(kid);
    setHistoryLoadingId(kid);
    try {
      const res = await fetch("/api/learning/history", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ knowledge_id: kid, detail: "full", limit: 20 }),
      });
      const json = await res.json();
      if (res.ok && Array.isArray(json.items)) {
        setHistoryCache((prev) => ({ ...prev, [kid]: json.items }));
      }
    } finally {
      setHistoryLoadingId(null);
    }
  };

  const executeUndo = async (eventId: string, scope = "global") => {
    const cleanReason = undoReason.trim();
    if (!cleanReason || undoBusy) return;
    setUndoBusy(true);
    setUndoMessage(null);
    try {
      const res = await fetch("/api/learning/undo", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ target_event_id: eventId, reason: cleanReason, scope }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        setUndoMessage({ kind: "err", text: json.message || "撤销失败" });
        return;
      }
      setUndoMessage({
        kind: "ok",
        text: `已安全撤销事件 ${eventId} → 补偿事件 ${json.receipt?.learning_event_id || ""}`,
      });
      setUndoTargetId(null);
      setUndoReason("");
      setHistoryCache({});
      requestReload();
      onKnowledgeChanged?.();
    } catch {
      setUndoMessage({ kind: "err", text: "网络错误，撤销未完成" });
    } finally {
      setUndoBusy(false);
    }
  };

  const filteredEntries = useMemo(() => {
    const list = data?.entries || [];
    const q = searchText.trim().toLowerCase();
    return list.filter((e) => {
      if (entryFilter === "active" && (e.state !== "active" || e.role === "caution")) return false;
      if (entryFilter === "caution" && (e.state !== "active" || e.role !== "caution")) return false;
      if (entryFilter === "withdrawn" && e.state !== "withdrawn") return false;
      if (q) {
        const hay = `${e.knowledge_id} ${e.question} ${e.conclusion} ${e.topics.join(" ")} ${e.constraints.join(" ")}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [data, entryFilter, searchText]);

  if (loading && !data) {
    return (
      <div className="flex justify-center py-20">
        <div className="w-7 h-7 border-2 border-slate-200 border-t-violet-600 rounded-full animate-spin" />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="bg-white border border-slate-200 rounded-2xl p-8 text-center space-y-3">
        <AlertTriangle size={24} className="text-amber-500 mx-auto" />
        <p className="text-sm text-slate-700">{error || "知识演化视图暂不可用"}</p>
        <button
          type="button"
          onClick={requestReload}
          className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-slate-900 text-white text-xs font-medium hover:bg-slate-800 cursor-pointer"
        >
          <RefreshCw size={12} /> 重试
        </button>
      </div>
    );
  }

  const { stats } = data;

  return (
    <div className="space-y-4">
      {/* Header + KPI Strip */}
      <div className="bg-white border border-slate-200/90 rounded-2xl p-4 shadow-xs space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-xl bg-violet-600 text-white flex items-center justify-center shadow-xs shrink-0">
              <Brain size={16} />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-slate-900">个人知识演化中心</h2>
              <p className="text-[11px] text-slate-500">
                来自你与本地 Agent 经追问、纠偏和明确认可沉淀的长期决策、词汇映射与检索反馈
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={requestReload}
            disabled={loading}
            className="h-8 px-2.5 rounded-lg border border-slate-200 text-xs text-slate-600 hover:text-slate-900 hover:bg-slate-50 inline-flex items-center gap-1 cursor-pointer shrink-0"
          >
            <RefreshCw size={12} className={loading ? "animate-spin" : ""} /> 刷新
          </button>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          <div className="rounded-xl bg-emerald-50/70 border border-emerald-200/70 p-2.5">
            <div className="text-[11px] text-emerald-700 font-medium">已确认决策</div>
            <div className="text-xl font-semibold text-emerald-950 tabular-nums mt-0.5">
              {stats.confirmedDecisions}
            </div>
          </div>
          <div className="rounded-xl bg-amber-50/70 border border-amber-200/70 p-2.5">
            <div className="text-[11px] text-amber-800 font-medium">避坑 / 待核条目</div>
            <div className="text-xl font-semibold text-amber-950 tabular-nums mt-0.5">
              {stats.cautionEntries}
            </div>
          </div>
          <div className="rounded-xl bg-blue-50/70 border border-blue-200/70 p-2.5">
            <div className="text-[11px] text-blue-700 font-medium">词汇桥接映射</div>
            <div className="text-xl font-semibold text-blue-950 tabular-nums mt-0.5">
              {stats.activeAliases}
            </div>
          </div>
          <div className="rounded-xl bg-violet-50/70 border border-violet-200/70 p-2.5">
            <div className="text-[11px] text-violet-700 font-medium">检索反馈 / 轨迹</div>
            <div className="text-xl font-semibold text-violet-950 tabular-nums mt-0.5">
              {stats.activeFeedback}
              <span className="text-xs font-normal text-violet-600 ml-1">/ {stats.traces}</span>
            </div>
          </div>
        </div>

        {/* Sub-tab bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-100">
          <div className="inline-flex rounded-xl bg-slate-100 p-1">
            <button
              type="button"
              onClick={() => setSubTab("decisions")}
              className={`h-7 px-3 rounded-lg text-xs font-medium cursor-pointer transition-colors ${
                subTab === "decisions" ? "bg-white text-violet-700 shadow-xs" : "text-slate-600 hover:text-slate-900"
              }`}
            >
              知识决策 ({data.entries.length})
            </button>
            <button
              type="button"
              onClick={() => setSubTab("aliases")}
              className={`h-7 px-3 rounded-lg text-xs font-medium cursor-pointer transition-colors ${
                subTab === "aliases" ? "bg-white text-blue-700 shadow-xs" : "text-slate-600 hover:text-slate-900"
              }`}
            >
              词汇映射 ({data.aliases.length})
            </button>
            <button
              type="button"
              onClick={() => setSubTab("feedback")}
              className={`h-7 px-3 rounded-lg text-xs font-medium cursor-pointer transition-colors ${
                subTab === "feedback" ? "bg-white text-emerald-700 shadow-xs" : "text-slate-600 hover:text-slate-900"
              }`}
            >
              检索反馈 ({data.feedback.length})
            </button>
          </div>
          <span className="text-[11px] text-slate-400 tabular-nums">
            累计事件 {stats.totalEvents} · 撤销 {stats.undoneEvents}
          </span>
        </div>
      </div>

      {undoMessage && (
        <div
          className={`rounded-xl border px-3.5 py-2.5 text-xs flex items-center justify-between gap-2 ${
            undoMessage.kind === "ok"
              ? "bg-emerald-50 border-emerald-200 text-emerald-800"
              : "bg-rose-50 border-rose-200 text-rose-800"
          }`}
        >
          <span>{undoMessage.text}</span>
          <button
            type="button"
            onClick={() => setUndoMessage(null)}
            className="text-xs underline cursor-pointer shrink-0"
          >
            关闭
          </button>
        </div>
      )}

      {/* Sub-tab 1: Decisions */}
      {subTab === "decisions" && (
        <div className="space-y-3">
          {data.entries.length > 0 && (
            <div className="flex flex-col sm:flex-row gap-2 items-stretch sm:items-center">
              <div className="flex-1 h-9 rounded-xl border border-slate-200 bg-white px-3 flex items-center gap-2">
                <Search size={14} className="text-slate-400 shrink-0" />
                <input
                  type="search"
                  value={searchText}
                  onChange={(e) => setSearchText(e.target.value)}
                  placeholder="筛选问题、结论、约束或主题标签…"
                  className="flex-1 bg-transparent text-xs text-slate-800 placeholder:text-slate-400 outline-none"
                />
              </div>
              <div className="inline-flex rounded-xl bg-white border border-slate-200 p-0.5 text-xs shrink-0">
                {(
                  [
                    ["all", "全部"],
                    ["active", "有效决策"],
                    ["caution", "避坑提醒"],
                    ["withdrawn", "已撤销"],
                  ] as [EntryFilter, string][]
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setEntryFilter(id)}
                    className={`h-7 px-2.5 rounded-lg font-medium cursor-pointer transition-colors ${
                      entryFilter === id ? "bg-violet-600 text-white" : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {filteredEntries.length === 0 ? (
            <div className="bg-white border border-slate-200/90 rounded-2xl py-12 px-6 text-center space-y-2">
              <Sparkles size={22} className="text-violet-400 mx-auto" />
              <h3 className="text-sm font-semibold text-slate-900">
                {data.entries.length === 0 ? "还没有沉淀的个人知识决策" : "当前筛选条件下暂无匹配决策"}
              </h3>
              <p className="text-xs text-slate-500 max-w-md mx-auto leading-relaxed">
                {data.entries.length === 0
                  ? "下次通过 Antigravity / Codex / Claude Code 检索你的 X 书签并在多轮追问后明确认可方案（例如“对，记住这个结论”）时，决策和来源回链会自动出现在这里。"
                  : "试试清空搜索关键词或切换状态过滤。"}
              </p>
            </div>
          ) : (
            filteredEntries.map((entry) => {
              const acc = ACCEPTANCE_BADGE[entry.acceptance];
              const prac = PRACTICE_BADGE[entry.practice];
              const isHistOpen = openHistoryId === entry.knowledge_id;
              const isUndoing = undoTargetId === entry.head_event_id;
              const bookmarkSources = entry.sources.filter((s) => s.kind === "bookmark" && s.tweet_id);

              return (
                <article
                  key={entry.knowledge_id}
                  className={`bg-white border rounded-2xl p-4 space-y-2.5 shadow-xs ${
                    entry.state === "withdrawn"
                      ? "border-slate-200 opacity-70"
                      : entry.role === "caution"
                        ? "border-amber-200/90"
                        : "border-slate-200/90"
                  }`}
                >
                  {/* Top metadata row */}
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                    <span className="font-mono font-semibold px-2 py-0.5 rounded-md bg-violet-50 text-violet-700 border border-violet-200/80">
                      {entry.knowledge_id} v{entry.current_version}
                    </span>
                    <span className={`px-2 py-0.5 rounded-full border font-medium ${acc.cls}`}>
                      {acc.label}
                    </span>
                    <span className={`px-2 py-0.5 rounded-full border font-medium ${prac.cls}`}>
                      {prac.label}
                    </span>
                    <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-600">
                      {EVIDENCE_LABEL[entry.evidence]}
                    </span>
                    {entry.state === "withdrawn" && (
                      <span className="px-2 py-0.5 rounded-full bg-slate-200 text-slate-700 font-medium">
                        已撤销
                      </span>
                    )}
                    <span className="ml-auto text-slate-400 tabular-nums">
                      更新于 {formatMinute(entry.updated_at)}
                    </span>
                  </div>

                  {/* Question & Conclusion */}
                  <div className="space-y-1">
                    <h3 className="text-sm font-semibold text-slate-900 leading-snug">
                      {entry.question}
                    </h3>
                    <p className="text-xs sm:text-sm text-slate-800 whitespace-pre-wrap leading-relaxed bg-slate-50/80 border border-slate-100 rounded-xl px-3 py-2">
                      {entry.conclusion}
                    </p>
                  </div>

                  {/* Constraints & Rejected options */}
                  {(entry.constraints.length > 0 || entry.applies_when.length > 0) && (
                    <div className="flex flex-wrap gap-1.5 text-[11px]">
                      {entry.constraints.map((c, i) => (
                        <span
                          key={`c-${i}`}
                          className="px-2 py-0.5 rounded-lg bg-blue-50/60 border border-blue-200/60 text-blue-800"
                        >
                          约束: {c}
                        </span>
                      ))}
                      {entry.applies_when.map((a, i) => (
                        <span
                          key={`a-${i}`}
                          className="px-2 py-0.5 rounded-lg bg-emerald-50/60 border border-emerald-200/60 text-emerald-800"
                        >
                          适用: {a}
                        </span>
                      ))}
                    </div>
                  )}

                  {entry.rejected_options.length > 0 && (
                    <div className="rounded-xl bg-rose-50/50 border border-rose-200/60 px-3 py-2 space-y-1 text-xs">
                      <div className="text-[11px] font-semibold text-rose-800 inline-flex items-center gap-1">
                        <XCircle size={12} /> 曾经否定的备选方案
                      </div>
                      {entry.rejected_options.map((r, i) => (
                        <div key={i} className="text-rose-900/90 text-[11px]">
                          • <span className="font-medium">{r.option}</span> — {r.reason}
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Topics + Source Bookmark Backlink Chips */}
                  <div className="flex flex-wrap items-center gap-1.5 pt-1">
                    {entry.topics.map((t) => (
                      <span
                        key={t}
                        className="text-[11px] px-2 py-0.5 rounded-full bg-slate-100 text-slate-600"
                      >
                        #{t}
                      </span>
                    ))}
                    {bookmarkSources.map((src) => (
                      <button
                        key={src.tweet_id}
                        type="button"
                        onClick={() => src.tweet_id && onJumpToBookmark(src.tweet_id)}
                        title={src.claim}
                        className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-full bg-blue-50 border border-blue-200/80 text-blue-700 hover:bg-blue-100 cursor-pointer transition-colors"
                      >
                        <Bookmark size={10} />
                        @{src.author_handle || src.tweet_id}
                        <ExternalLink size={9} />
                      </button>
                    ))}
                  </div>

                  {/* Action Footer */}
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 text-xs">
                    <button
                      type="button"
                      onClick={() => void toggleEvolution(entry.knowledge_id)}
                      className="inline-flex items-center gap-1 text-violet-700 hover:text-violet-900 font-medium cursor-pointer"
                    >
                      <GitBranch size={13} />
                      {isHistOpen ? "收起版本演化" : `查看版本演化 (v1~v${entry.current_version})`}
                      {isHistOpen ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                    </button>

                    {entry.state === "active" && (
                      <button
                        type="button"
                        onClick={() => {
                          setUndoTargetId(isUndoing ? null : entry.head_event_id);
                          setUndoReason("");
                        }}
                        className="inline-flex items-center gap-1 text-slate-500 hover:text-rose-600 cursor-pointer"
                      >
                        <Undo2 size={12} /> 撤销最新版本
                      </button>
                    )}
                  </div>

                  {/* Inline Safe Undo Confirmation */}
                  {isUndoing && (
                    <div className="rounded-xl border border-rose-200 bg-rose-50/60 p-3 space-y-2 text-xs">
                      <div className="font-medium text-rose-900">
                        将撤销事件 <code className="bg-white px-1 rounded">{entry.head_event_id}</code>（生成补偿版本，不会物理删除历史）：
                      </div>
                      <div className="flex flex-col sm:flex-row gap-2">
                        <input
                          type="text"
                          value={undoReason}
                          onChange={(e) => setUndoReason(e.target.value)}
                          placeholder="请输入撤销理由（必填，例如：实测不适用 / 误沉淀）"
                          className="flex-1 h-8 px-2.5 rounded-lg border border-rose-200 bg-white outline-none focus:border-rose-400"
                        />
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            disabled={undoBusy || !undoReason.trim()}
                            onClick={() => void executeUndo(entry.head_event_id, entry.scope)}
                            className="h-8 px-3 rounded-lg bg-rose-600 text-white font-medium hover:bg-rose-700 disabled:opacity-40 cursor-pointer inline-flex items-center gap-1"
                          >
                            {undoBusy && <Loader2 size={12} className="animate-spin" />}
                            确认撤销
                          </button>
                          <button
                            type="button"
                            onClick={() => setUndoTargetId(null)}
                            className="h-8 px-2.5 rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 cursor-pointer"
                          >
                            取消
                          </button>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Full Version Evolution Timeline */}
                  {isHistOpen && (
                    <div className="pt-2 border-t border-slate-100 space-y-2">
                      {historyLoadingId === entry.knowledge_id ? (
                        <div className="flex items-center gap-1.5 text-xs text-slate-500 py-2">
                          <Loader2 size={13} className="animate-spin text-violet-600" />
                          加载版本演化历史…
                        </div>
                      ) : (
                        (historyCache[entry.knowledge_id] || []).map((rev) => (
                          <div
                            key={`${entry.knowledge_id}-v${rev.version}`}
                            className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-2.5 text-xs space-y-1"
                          >
                            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                              <span className="font-mono font-semibold text-slate-800">v{rev.version}</span>
                              {rev.state === "current" && (
                                <span className="inline-flex items-center gap-0.5 text-emerald-700 font-medium">
                                  <CheckCircle2 size={11} /> 当前版本
                                </span>
                              )}
                              {rev.acceptance && (
                                <span className="px-1.5 rounded bg-white border border-slate-200 text-slate-600">
                                  {rev.acceptance}
                                </span>
                              )}
                              {rev.practice && (
                                <span className="px-1.5 rounded bg-white border border-slate-200 text-slate-600">
                                  {rev.practice}
                                </span>
                              )}
                              <span className="ml-auto text-slate-400 tabular-nums">
                                {formatMinute(rev.created_at)}
                              </span>
                            </div>
                            {rev.entry?.conclusion && (
                              <p className="text-slate-800 whitespace-pre-wrap leading-relaxed">
                                {rev.entry.conclusion}
                              </p>
                            )}
                            {rev.reason && (
                              <p className="text-[11px] text-slate-500">演化理由：{rev.reason}</p>
                            )}
                          </div>
                        ))
                      )}
                    </div>
                  )}
                </article>
              );
            })
          )}
        </div>
      )}

      {/* Sub-tab 2: Query Aliases */}
      {subTab === "aliases" && (
        <div className="bg-white border border-slate-200/90 rounded-2xl p-4 shadow-xs space-y-2.5">
          {data.aliases.length === 0 ? (
            <div className="py-10 text-center text-xs text-slate-500">
              尚未学习个人词汇桥接映射（例如「越聊越笨 → Context Rot」）。
            </div>
          ) : (
            data.aliases.map((al) => {
              const rel = RELATION_BADGE[al.relation];
              const isUndoing = undoTargetId === al.head_event_id;
              return (
                <div
                  key={al.alias_id}
                  className="rounded-xl border border-slate-200/80 p-3 text-xs space-y-2"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-slate-900">{al.term}</span>
                    <ArrowRight size={13} className="text-slate-400" />
                    <span className="font-mono font-medium text-blue-700">{al.expansion}</span>
                    <span className={`px-2 py-0.5 rounded-full border text-[11px] font-medium ${rel.cls}`}>
                      {rel.label}
                    </span>
                    <span className="text-[11px] text-slate-400">intent: {al.intent}</span>
                    <button
                      type="button"
                      onClick={() => {
                        setUndoTargetId(isUndoing ? null : al.head_event_id);
                        setUndoReason("");
                      }}
                      className="ml-auto inline-flex items-center gap-1 text-slate-400 hover:text-rose-600 cursor-pointer"
                    >
                      <Undo2 size={12} /> 撤销
                    </button>
                  </div>
                  {isUndoing && (
                    <div className="flex flex-col sm:flex-row gap-2 pt-1">
                      <input
                        type="text"
                        value={undoReason}
                        onChange={(e) => setUndoReason(e.target.value)}
                        placeholder="请输入撤销理由…"
                        className="flex-1 h-7 px-2 rounded-lg border border-rose-200 outline-none"
                      />
                      <button
                        type="button"
                        disabled={undoBusy || !undoReason.trim()}
                        onClick={() => void executeUndo(al.head_event_id, al.scope)}
                        className="h-7 px-3 rounded-lg bg-rose-600 text-white font-medium disabled:opacity-40 cursor-pointer"
                      >
                        确认撤销
                      </button>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}

      {/* Sub-tab 3: Retrieval Feedback */}
      {subTab === "feedback" && (
        <div className="bg-white border border-slate-200/90 rounded-2xl p-4 shadow-xs space-y-2.5">
          {data.feedback.length === 0 ? (
            <div className="py-10 text-center text-xs text-slate-500">
              尚未记录意图内检索相关性反馈。
            </div>
          ) : (
            data.feedback.map((fb) => {
              const isUndoing = undoTargetId === fb.learning_event_id;
              return (
                <div
                  key={fb.feedback_id}
                  className="rounded-xl border border-slate-200/80 p-3 text-xs space-y-2"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium ${
                        fb.direction === "positive"
                          ? "bg-emerald-50 text-emerald-700"
                          : "bg-rose-50 text-rose-700"
                      }`}
                    >
                      {fb.direction === "positive" ? <ThumbsUp size={11} /> : <ThumbsDown size={11} />}
                      {fb.direction === "positive" ? "正向加权" : "负向降权"}
                    </span>
                    <span className="font-mono text-[11px] bg-slate-100 text-slate-700 px-1.5 py-0.5 rounded">
                      intent: {fb.intent}
                    </span>
                    <button
                      type="button"
                      onClick={() => onJumpToBookmark(fb.tweet_id)}
                      className="inline-flex items-center gap-1 text-blue-600 hover:underline cursor-pointer"
                    >
                      书签 {fb.tweet_id} <ExternalLink size={10} />
                    </button>
                    <span className="text-slate-600">{fb.reason}</span>
                    <button
                      type="button"
                      onClick={() => {
                        setUndoTargetId(isUndoing ? null : fb.learning_event_id);
                        setUndoReason("");
                      }}
                      className="ml-auto inline-flex items-center gap-1 text-slate-400 hover:text-rose-600 cursor-pointer"
                    >
                      <Undo2 size={12} /> 撤销
                    </button>
                  </div>
                  {isUndoing && (
                    <div className="flex flex-col sm:flex-row gap-2 pt-1">
                      <input
                        type="text"
                        value={undoReason}
                        onChange={(e) => setUndoReason(e.target.value)}
                        placeholder="请输入撤销理由…"
                        className="flex-1 h-7 px-2 rounded-lg border border-rose-200 outline-none"
                      />
                      <button
                        type="button"
                        disabled={undoBusy || !undoReason.trim()}
                        onClick={() => void executeUndo(fb.learning_event_id, fb.scope)}
                        className="h-7 px-3 rounded-lg bg-rose-600 text-white font-medium disabled:opacity-40 cursor-pointer"
                      >
                        确认撤销
                      </button>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}
