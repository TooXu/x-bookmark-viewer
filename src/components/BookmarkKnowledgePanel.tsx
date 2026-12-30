import { useState, useEffect, useCallback } from "react";
import {
  StickyNote,
  Save,
  History,
  Hash,
  Plus,
  X,
  Folder,
  FolderPlus,
  Check,
  Globe,
  ExternalLink,
  Brain,
  Loader2,
  ChevronDown,
  ChevronUp,
  RotateCcw,
  Sparkles,
  RefreshCw,
  Trash2,
  Image as ImageIcon,
  Film,
} from "lucide-react";
import type {
  BookmarkItem,
  CollectionFacet,
  LearningHistoryItem,
  NoteRevisionItem,
  ReadStatus,
} from "../lib/types";
import { formatMinute } from "../lib/utils";

interface Props {
  bm: BookmarkItem;
  allCollections: CollectionFacet[];
  allCustomTags: { tag: string; count: number }[];
  learningUiEnabled?: boolean;
  onPatched: (id: string, patch: Partial<BookmarkItem>) => void;
  onKnowledgeMutated: () => void;
  onCustomTagClick?: (tag: string) => void;
  onCollectionClick?: (collectionId: string) => void;
  onOpenLearningTab?: (knowledgeId?: string) => void;
}

const READ_STATUS_OPTIONS: { id: ReadStatus; label: string }[] = [
  { id: "unread", label: "未读" },
  { id: "reading", label: "在读" },
  { id: "read", label: "已读" },
  { id: "archived", label: "已归档" },
];

interface WebpageContentPayload {
  ok?: boolean;
  title?: string;
  siteName?: string;
  url?: string;
  content?: string;
  fetchedAt?: string;
  error?: string;
}

export function BookmarkKnowledgePanel({
  bm,
  allCollections,
  allCustomTags,
  learningUiEnabled,
  onPatched,
  onKnowledgeMutated,
  onCustomTagClick,
  onCollectionClick,
  onOpenLearningTab,
}: Props) {
  const [noteDraft, setNoteDraft] = useState(bm.note || "");
  const [summaryDraft, setSummaryDraft] = useState(bm.summary || "");
  const [readStatus, setReadStatus] = useState<ReadStatus>(bm.readStatus || "unread");
  const [savingNote, setSavingNote] = useState(false);
  const [noteSavedMsg, setNoteSavedMsg] = useState<string | null>(null);
  const [noteError, setNoteError] = useState<string | null>(null);

  // AI Multimodal Summary state
  const [aiBusy, setAiBusy] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);

  // Note revisions drawer
  const [revisionsOpen, setRevisionsOpen] = useState(false);
  const [revisionsLoading, setRevisionsLoading] = useState(false);
  const [revisions, setRevisions] = useState<NoteRevisionItem[]>([]);

  // Custom tags
  const [tagInput, setTagInput] = useState("");
  const [tagBusy, setTagBusy] = useState(false);
  const [tagError, setTagError] = useState<string | null>(null);

  // Collections
  const [colBusyId, setColBusyId] = useState<string | null>(null);
  const [creatingCol, setCreatingCol] = useState(false);
  const [newColName, setNewColName] = useState("");

  // Archived external webpages reader
  const archivedWebpages = bm.archivedWebpages || [];
  const [activeWpIdx, setActiveWpIdx] = useState(0);
  const [wpOpen, setWpOpen] = useState(false);
  const [wpCache, setWpCache] = useState<Record<string, WebpageContentPayload>>({});
  const [wpLoadingUrl, setWpLoadingUrl] = useState<string | null>(null);

  // 002 Learning backlink cards (lazy loaded when learningCount > 0)
  const hasLearningBacklinks = Boolean(learningUiEnabled && (bm.learningCount || 0) > 0);
  const [backlinks, setBacklinks] = useState<LearningHistoryItem[]>([]);
  const [backlinksLoaded, setBacklinksLoaded] = useState(!hasLearningBacklinks);
  const [expandedKnowledgeId, setExpandedKnowledgeId] = useState<string | null>(null);
  const [knowledgeDetails, setKnowledgeDetails] = useState<Record<string, LearningHistoryItem[]>>({});
  const [detailLoadingId, setDetailLoadingId] = useState<string | null>(null);

  const noteDirty = noteDraft !== (bm.note || "") || summaryDraft !== (bm.summary || "");

  const handleGenerateAiSummary = useCallback(
    async (force = false) => {
      if (aiBusy) return;
      setAiBusy(true);
      setAiError(null);
      try {
        const res = await fetch(`/api/ai-summary/bookmarks/${encodeURIComponent(bm.id)}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ force }),
        });
        const data = await res.json();
        if (!res.ok || !data.aiSummary) {
          setAiError(data.message || "生成 AI 总结失败");
          return;
        }
        onPatched(bm.id, { aiSummary: data.aiSummary });
        onKnowledgeMutated();
      } catch {
        setAiError("网络错误，无法生成 AI 总结");
      } finally {
        setAiBusy(false);
      }
    },
    [aiBusy, bm.id, onPatched, onKnowledgeMutated]
  );

  const handleDeleteAiSummary = useCallback(async () => {
    if (aiBusy) return;
    setAiBusy(true);
    setAiError(null);
    try {
      const res = await fetch(`/api/ai-summary/bookmarks/${encodeURIComponent(bm.id)}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setAiError(data.message || "清除 AI 总结失败");
        return;
      }
      onPatched(bm.id, { aiSummary: undefined });
      onKnowledgeMutated();
    } catch {
      setAiError("网络错误，清除失败");
    } finally {
      setAiBusy(false);
    }
  }, [aiBusy, bm.id, onPatched, onKnowledgeMutated]);

  const saveNoteAndSummary = useCallback(async () => {
    if (savingNote) return;
    setSavingNote(true);
    setNoteError(null);
    setNoteSavedMsg(null);
    try {
      const res = await fetch(`/api/knowledge/bookmarks/${encodeURIComponent(bm.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          noteMd: noteDraft,
          summary: summaryDraft,
          readStatus,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setNoteError(data.message || "保存失败");
        return;
      }
      onPatched(bm.id, {
        note: data.annotation.noteMd || undefined,
        summary: data.annotation.summary || undefined,
        readStatus: data.annotation.readStatus !== "unread" ? data.annotation.readStatus : undefined,
      });
      onKnowledgeMutated();
      setNoteSavedMsg("已保存");
      window.setTimeout(() => setNoteSavedMsg(null), 2000);
    } catch {
      setNoteError("网络错误，保存失败");
    } finally {
      setSavingNote(false);
    }
  }, [bm.id, noteDraft, summaryDraft, readStatus, savingNote, onPatched, onKnowledgeMutated]);

  const handleReadStatusChange = async (next: ReadStatus) => {
    setReadStatus(next);
    onPatched(bm.id, { readStatus: next !== "unread" ? next : undefined });
    try {
      const res = await fetch(`/api/knowledge/bookmarks/${encodeURIComponent(bm.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ readStatus: next }),
      });
      if (res.ok) onKnowledgeMutated();
    } catch {
      // ignore non-fatal network blip
    }
  };

  const toggleRevisions = async () => {
    const nextOpen = !revisionsOpen;
    setRevisionsOpen(nextOpen);
    if (!nextOpen) return;
    setRevisionsLoading(true);
    try {
      const res = await fetch(`/api/knowledge/bookmarks/${encodeURIComponent(bm.id)}/revisions`);
      const data = await res.json();
      if (res.ok && Array.isArray(data.revisions)) {
        setRevisions(data.revisions);
      }
    } finally {
      setRevisionsLoading(false);
    }
  };

  const mutateTags = async (ops: { add?: string[]; remove?: string[] }) => {
    if (tagBusy) return;
    setTagBusy(true);
    setTagError(null);
    try {
      const res = await fetch(`/api/knowledge/bookmarks/${encodeURIComponent(bm.id)}/tags`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(ops),
      });
      const data = await res.json();
      if (!res.ok) {
        setTagError(data.message || "更新标签失败");
        return;
      }
      onPatched(bm.id, { customTags: data.customTags?.length ? data.customTags : undefined });
      onKnowledgeMutated();
      if (ops.add?.length) setTagInput("");
    } catch {
      setTagError("网络错误");
    } finally {
      setTagBusy(false);
    }
  };

  const handleAddTagSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const t = tagInput.trim();
    if (!t) return;
    void mutateTags({ add: [t] });
  };

  const toggleCollectionMembership = async (col: CollectionFacet) => {
    if (colBusyId) return;
    const isMember = (bm.collections || []).some((c) => c.id === col.id);
    setColBusyId(col.id);
    try {
      const res = isMember
        ? await fetch(
            `/api/knowledge/collections/${encodeURIComponent(col.id)}/items/${encodeURIComponent(bm.id)}`,
            { method: "DELETE" }
          )
        : await fetch(`/api/knowledge/collections/${encodeURIComponent(col.id)}/items`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ tweetId: bm.id }),
          });
      const data = await res.json();
      if (res.ok) {
        onPatched(bm.id, { collections: data.collections?.length ? data.collections : undefined });
        onKnowledgeMutated();
      }
    } finally {
      setColBusyId(null);
    }
  };

  const handleCreateAndJoinCollection = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = newColName.trim();
    if (!name || colBusyId) return;
    setColBusyId("__new__");
    try {
      const createRes = await fetch("/api/knowledge/collections", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      const created = await createRes.json();
      if (!createRes.ok || !created.collection?.id) return;
      const joinRes = await fetch(
        `/api/knowledge/collections/${encodeURIComponent(created.collection.id)}/items`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ tweetId: bm.id }),
        }
      );
      const joined = await joinRes.json();
      if (joinRes.ok) {
        onPatched(bm.id, { collections: joined.collections?.length ? joined.collections : undefined });
      }
      setNewColName("");
      setCreatingCol(false);
      onKnowledgeMutated();
    } finally {
      setColBusyId(null);
    }
  };

  // Load archived webpage content lazily on user toggle/tab click
  const loadWebpageContent = useCallback(
    async (url: string) => {
      if (wpCache[url] || wpLoadingUrl === url) return;
      setWpLoadingUrl(url);
      try {
        const res = await fetch(`/api/webpage-content?url=${encodeURIComponent(url)}`);
        const data = (await res.json()) as WebpageContentPayload;
        setWpCache((prev) => ({ ...prev, [url]: data }));
      } catch {
        setWpCache((prev) => ({ ...prev, [url]: { error: "加载归档外链失败" } }));
      } finally {
        setWpLoadingUrl(null);
      }
    },
    [wpCache, wpLoadingUrl]
  );

  const handleToggleWebpageReader = () => {
    const nextOpen = !wpOpen;
    setWpOpen(nextOpen);
    if (nextOpen && archivedWebpages[activeWpIdx]) {
      void loadWebpageContent(archivedWebpages[activeWpIdx].url);
    }
  };

  const handleSelectWebpageTab = (idx: number) => {
    setActiveWpIdx(idx);
    if (archivedWebpages[idx]) {
      void loadWebpageContent(archivedWebpages[idx].url);
    }
  };

  // Lazy load 002 learning backlinks when bookmark has linked decisions
  useEffect(() => {
    if (!hasLearningBacklinks) return;
    let cancelled = false;
    fetch("/api/learning/history", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tweet_id: bm.id, detail: "summary", limit: 10 }),
    })
      .then((r) => r.json())
      .then((data) => {
        if (!cancelled && data.ok && Array.isArray(data.items)) {
          setBacklinks(data.items);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setBacklinksLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [bm.id, hasLearningBacklinks]);

  const backlinksLoading = hasLearningBacklinks && !backlinksLoaded;

  const toggleBacklinkDetail = async (kid: string) => {
    if (expandedKnowledgeId === kid) {
      setExpandedKnowledgeId(null);
      return;
    }
    setExpandedKnowledgeId(kid);
    if (knowledgeDetails[kid]) return;
    setDetailLoadingId(kid);
    try {
      const res = await fetch("/api/learning/history", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ knowledge_id: kid, detail: "full", limit: 10 }),
      });
      const data = await res.json();
      if (res.ok && Array.isArray(data.items)) {
        setKnowledgeDetails((prev) => ({ ...prev, [kid]: data.items }));
      }
    } finally {
      setDetailLoadingId(null);
    }
  };

  const currentTagsLower = new Set((bm.customTags || []).map((t) => t.toLowerCase()));
  const suggestedTags = allCustomTags
    .filter((t) => !currentTagsLower.has(t.tag.toLowerCase()))
    .slice(0, 6);
  const memberColIds = new Set((bm.collections || []).map((c) => c.id));
  const activeWpMeta = archivedWebpages[activeWpIdx];
  const activeWpData = activeWpMeta ? wpCache[activeWpMeta.url] : undefined;

  return (
    <div
      onClick={(e) => e.stopPropagation()}
      className="mt-3 pt-3 border-t border-slate-200/80 space-y-3"
    >
      {/* 0. AI Multimodal Summary Card */}
      <div className="rounded-xl border border-purple-200/80 bg-purple-50/40 p-3 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-purple-950">
              <Sparkles size={13} className="text-purple-600" />
              AI 多模态总结
            </span>
            {bm.aiSummary && (
              <>
                <span className="text-[10px] font-mono px-1.5 py-0.5 rounded-full bg-white border border-purple-200/80 text-purple-700">
                  {bm.aiSummary.model}
                </span>
                {bm.aiSummary.inputSources.some((s) => s.startsWith("video(")) && (
                  <span className="inline-flex items-center gap-0.5 text-[10px] px-1.5 py-0.5 rounded-full bg-white border border-purple-200/80 text-purple-700">
                    <Film size={10} /> 已看视频
                  </span>
                )}
                {bm.aiSummary.imageCount > 0 && (
                  <span className="inline-flex items-center gap-0.5 text-[10px] px-1.5 py-0.5 rounded-full bg-white border border-purple-200/80 text-purple-700">
                    <ImageIcon size={10} /> 已读 {bm.aiSummary.imageCount} 张图
                  </span>
                )}
              </>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            {bm.aiSummary ? (
              <>
                <button
                  type="button"
                  disabled={aiBusy}
                  onClick={() => void handleGenerateAiSummary(true)}
                  className="inline-flex items-center gap-1 h-7 px-2.5 rounded-lg bg-white border border-purple-200 text-purple-700 text-xs font-medium hover:bg-purple-50 disabled:opacity-50 cursor-pointer transition-colors"
                >
                  {aiBusy ? (
                    <Loader2 size={12} className="animate-spin" />
                  ) : (
                    <RefreshCw size={11} />
                  )}
                  重新生成
                </button>
                <button
                  type="button"
                  disabled={aiBusy}
                  onClick={() => void handleDeleteAiSummary()}
                  title="清除此条 AI 总结"
                  className="inline-flex items-center justify-center h-7 w-7 rounded-lg bg-white border border-slate-200 text-slate-500 hover:text-rose-600 hover:border-rose-200 disabled:opacity-50 cursor-pointer transition-colors"
                >
                  <Trash2 size={12} />
                </button>
              </>
            ) : (
              <button
                type="button"
                disabled={aiBusy}
                onClick={() => void handleGenerateAiSummary(false)}
                className="inline-flex items-center gap-1.5 h-7 px-3 rounded-lg bg-purple-600 text-white text-xs font-medium hover:bg-purple-700 disabled:opacity-50 cursor-pointer transition-colors"
              >
                {aiBusy ? (
                  <Loader2 size={12} className="animate-spin" />
                ) : (
                  <Sparkles size={12} />
                )}
                {aiBusy ? "正在多模态分析…" : "生成 AI 总结"}
              </button>
            )}
          </div>
        </div>

        {aiError && (
          <div className="rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-2 text-xs text-rose-700">
            {aiError}
          </div>
        )}

        {bm.aiSummary ? (
          <div className="space-y-2 text-xs text-slate-800">
            <p className="font-medium text-slate-900 leading-relaxed bg-white/80 border border-purple-100 rounded-lg px-2.5 py-2">
              {bm.aiSummary.oneLiner}
            </p>

            {bm.aiSummary.keyPoints.length > 0 && (
              <ul className="space-y-1 pl-4 list-disc text-slate-700 leading-relaxed">
                {bm.aiSummary.keyPoints.map((pt, idx) => (
                  <li key={`${idx}-${pt.slice(0, 16)}`}>{pt}</li>
                ))}
              </ul>
            )}

            {bm.aiSummary.valueNote && (
              <div className="rounded-lg bg-purple-100/50 border border-purple-200/60 px-2.5 py-1.5 text-purple-950 leading-relaxed">
                <span className="font-semibold text-purple-800">价值 / 行动建议：</span>
                {bm.aiSummary.valueNote}
              </div>
            )}

            {bm.aiSummary.keywords.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                <span className="text-[10px] text-slate-400">关键词（点击加为标签）:</span>
                {bm.aiSummary.keywords.map((kw) => {
                  const alreadyTagged = currentTagsLower.has(kw.toLowerCase());
                  return (
                    <button
                      key={kw}
                      type="button"
                      disabled={tagBusy || alreadyTagged}
                      onClick={() => void mutateTags({ add: [kw] })}
                      title={alreadyTagged ? "已添加为自定义标签" : `将「${kw}」加入自定义标签`}
                      className={`inline-flex items-center gap-0.5 text-[11px] px-2 py-0.5 rounded-full border transition-colors ${
                        alreadyTagged
                          ? "bg-teal-50 border-teal-200 text-teal-700 cursor-default"
                          : "bg-white border-purple-200/80 text-purple-800 hover:bg-purple-100/70 cursor-pointer"
                      }`}
                    >
                      {alreadyTagged ? <Check size={10} /> : <Plus size={10} />}
                      {kw}
                    </button>
                  );
                })}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[10px] text-slate-500 pt-1 border-t border-purple-200/50 tabular-nums">
              {bm.aiSummary.inputSources.length > 0 && (
                <span>分析来源: {bm.aiSummary.inputSources.join(" · ")}</span>
              )}
              <span>更新于 {formatMinute(bm.aiSummary.updatedAt)}</span>
            </div>
          </div>
        ) : (
          <p className="text-[11px] text-slate-500 leading-relaxed">
            结合推文正文、引用推文、长文/归档外链与推文图片生成中文结构化总结，自动缓存至本地{" "}
            <code className="bg-white/80 px-1 rounded">knowledge.db</code> 并加入站内检索与 MCP。
          </p>
        )}
      </div>

      {/* 1. Personal Note & Reading Status */}
      <div className="rounded-xl border border-emerald-200/70 bg-emerald-50/35 p-3 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-900">
            <StickyNote size={13} className="text-emerald-600" />
            个人笔记与阅读状态
          </span>
          <div className="flex flex-wrap items-center gap-1">
            {READ_STATUS_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => handleReadStatusChange(opt.id)}
                className={`px-2 py-0.5 rounded-full text-[11px] font-medium border cursor-pointer transition-colors ${
                  readStatus === opt.id
                    ? "bg-slate-900 border-slate-900 text-white"
                    : "bg-white border-slate-200 text-slate-600 hover:border-slate-300"
                }`}
              >
                {opt.label}
              </button>
            ))}
            <button
              type="button"
              onClick={toggleRevisions}
              title="查看历史笔记版本"
              className={`ml-1 inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] border cursor-pointer transition-colors ${
                revisionsOpen
                  ? "bg-emerald-700 border-emerald-700 text-white"
                  : "bg-white border-slate-200 text-slate-600 hover:text-slate-900"
              }`}
            >
              <History size={11} /> 历史
            </button>
          </div>
        </div>

        <input
          type="text"
          maxLength={500}
          value={summaryDraft}
          onChange={(e) => setSummaryDraft(e.target.value)}
          placeholder="一句话摘要（可选，搜索时高权重命中）"
          className="w-full h-8 px-2.5 text-xs rounded-lg border border-slate-200 bg-white text-slate-800 placeholder:text-slate-400 outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/15"
        />

        <textarea
          rows={3}
          value={noteDraft}
          onChange={(e) => setNoteDraft(e.target.value)}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
              e.preventDefault();
              void saveNoteAndSummary();
            }
          }}
          placeholder="记录你的思考、关键摘录或待实践事项（支持 Markdown，⌘/Ctrl+S 保存，自动写入 knowledge.db 并立即可被 Agent 检索）…"
          className="w-full p-2.5 text-xs leading-relaxed rounded-lg border border-slate-200 bg-white text-slate-800 placeholder:text-slate-400 outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/15 resize-y"
        />

        <div className="flex items-center justify-between gap-2">
          <div className="text-[11px] text-slate-500">
            {noteError ? (
              <span className="text-rose-600">{noteError}</span>
            ) : noteSavedMsg ? (
              <span className="text-emerald-700 font-medium inline-flex items-center gap-1">
                <Check size={12} /> {noteSavedMsg}
              </span>
            ) : noteDirty ? (
              <span className="text-amber-700">有未保存修改（⌘/Ctrl+S）</span>
            ) : (
              <span>覆盖非空旧笔记会自动留存历史版本</span>
            )}
          </div>
          <button
            type="button"
            disabled={savingNote || !noteDirty}
            onClick={() => void saveNoteAndSummary()}
            className="inline-flex items-center gap-1.5 h-7 px-3 rounded-lg bg-emerald-600 text-white text-xs font-medium hover:bg-emerald-700 disabled:opacity-40 disabled:cursor-default cursor-pointer transition-colors"
          >
            {savingNote ? <Loader2 size={12} className="animate-spin" /> : <Save size={12} />}
            保存笔记
          </button>
        </div>

        {/* Note Revision History Drawer */}
        {revisionsOpen && (
          <div className="pt-2 border-t border-emerald-200/70 space-y-1.5">
            <div className="text-[11px] font-medium text-emerald-900">历史版本记录</div>
            {revisionsLoading ? (
              <div className="text-xs text-slate-500 flex items-center gap-1.5 py-1">
                <Loader2 size={12} className="animate-spin" /> 加载中…
              </div>
            ) : revisions.length === 0 ? (
              <div className="text-[11px] text-slate-500">暂无历史修订（修改已有笔记后会自动归档旧版）</div>
            ) : (
              <div className="space-y-1.5 max-h-48 overflow-y-auto">
                {revisions.map((rev) => (
                  <div
                    key={rev.id}
                    className="rounded-lg border border-slate-200 bg-white p-2 text-xs space-y-1"
                  >
                    <div className="flex items-center justify-between text-[11px] text-slate-500">
                      <span>
                        {formatMinute(rev.createdAt)} · {rev.reason}
                      </span>
                      <button
                        type="button"
                        onClick={() => setNoteDraft(rev.previousNoteMd)}
                        className="inline-flex items-center gap-1 text-emerald-700 hover:underline cursor-pointer"
                      >
                        <RotateCcw size={11} /> 载入编辑框
                      </button>
                    </div>
                    <p className="text-slate-700 whitespace-pre-wrap line-clamp-3">
                      {rev.previousNoteMd}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* 2. Custom Tags & Collections */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        {/* Custom Tags */}
        <div className="rounded-xl border border-slate-200/80 bg-slate-50/60 p-2.5 space-y-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-700">
            <Hash size={12} className="text-teal-600" />
            自定义标签
          </div>
          <div className="flex flex-wrap gap-1.5">
            {(bm.customTags || []).map((tag) => (
              <span
                key={tag}
                className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-full bg-teal-50 border border-teal-200 text-teal-800"
              >
                <button
                  type="button"
                  onClick={() => onCustomTagClick?.(tag)}
                  className="hover:underline cursor-pointer"
                >
                  #{tag}
                </button>
                <button
                  type="button"
                  aria-label={`移除标签 ${tag}`}
                  disabled={tagBusy}
                  onClick={() => void mutateTags({ remove: [tag] })}
                  className="text-teal-600 hover:text-rose-600 cursor-pointer"
                >
                  <X size={11} />
                </button>
              </span>
            ))}
          </div>
          <form onSubmit={handleAddTagSubmit} className="flex items-center gap-1.5">
            <input
              type="text"
              maxLength={40}
              value={tagInput}
              onChange={(e) => setTagInput(e.target.value)}
              placeholder="输入标签回车…"
              className="flex-1 min-w-0 h-7 px-2 text-xs rounded-lg border border-slate-200 bg-white outline-none focus:border-teal-500"
            />
            <button
              type="submit"
              disabled={tagBusy || !tagInput.trim()}
              className="h-7 px-2 rounded-lg bg-teal-600 text-white text-xs font-medium hover:bg-teal-700 disabled:opacity-40 cursor-pointer inline-flex items-center gap-0.5 shrink-0"
            >
              <Plus size={12} /> 加标签
            </button>
          </form>
          {suggestedTags.length > 0 && (
            <div className="flex flex-wrap items-center gap-1 pt-0.5">
              <span className="text-[10px] text-slate-400">常用:</span>
              {suggestedTags.map((s) => (
                <button
                  key={s.tag}
                  type="button"
                  disabled={tagBusy}
                  onClick={() => void mutateTags({ add: [s.tag] })}
                  className="text-[10px] px-1.5 py-0.5 rounded-full bg-white border border-slate-200 text-slate-600 hover:border-teal-300 hover:text-teal-700 cursor-pointer"
                >
                  +{s.tag}
                </button>
              ))}
            </div>
          )}
          {tagError && <div className="text-[11px] text-rose-600">{tagError}</div>}
        </div>

        {/* Collections */}
        <div className="rounded-xl border border-slate-200/80 bg-slate-50/60 p-2.5 space-y-2">
          <div className="flex items-center justify-between gap-1.5">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700">
              <Folder size={12} className="text-indigo-600" />
              所属专题合集
            </span>
            {!creatingCol && (
              <button
                type="button"
                onClick={() => setCreatingCol(true)}
                className="inline-flex items-center gap-0.5 text-[11px] text-indigo-600 hover:text-indigo-800 cursor-pointer"
              >
                <FolderPlus size={11} /> 新建
              </button>
            )}
          </div>

          <div className="flex flex-wrap gap-1.5">
            {allCollections.length === 0 && !creatingCol ? (
              <span className="text-[11px] text-slate-400">暂无合集，点击右上角新建</span>
            ) : (
              allCollections.map((col) => {
                const selected = memberColIds.has(col.id);
                return (
                  <span key={col.id} className="inline-flex items-center">
                    <button
                      type="button"
                      disabled={colBusyId !== null}
                      onClick={() => void toggleCollectionMembership(col)}
                      className={`h-6 px-2 text-[11px] font-medium inline-flex items-center gap-1 border cursor-pointer transition-colors ${
                        selected
                          ? "rounded-l-full bg-indigo-600 border-indigo-600 text-white"
                          : "rounded-full bg-white border-slate-200 text-slate-600 hover:border-indigo-300 hover:text-indigo-700"
                      }`}
                    >
                      {selected && <Check size={10} />}
                      <span>{col.name}</span>
                    </button>
                    {selected && onCollectionClick && (
                      <button
                        type="button"
                        title={`筛选合集「${col.name}」`}
                        onClick={() => onCollectionClick(col.id)}
                        className="h-6 px-1.5 rounded-r-full bg-indigo-700 border border-l-0 border-indigo-700 text-indigo-100 hover:text-white text-[10px] cursor-pointer"
                      >
                        看全部
                      </button>
                    )}
                  </span>
                );
              })
            )}
          </div>

          {creatingCol && (
            <form onSubmit={handleCreateAndJoinCollection} className="flex items-center gap-1">
              <input
                type="text"
                autoFocus
                maxLength={80}
                value={newColName}
                onChange={(e) => setNewColName(e.target.value)}
                placeholder="新合集名并加入…"
                className="flex-1 min-w-0 h-7 px-2 text-xs rounded-lg border border-indigo-300 bg-white outline-none"
              />
              <button
                type="submit"
                disabled={colBusyId !== null || !newColName.trim()}
                className="h-7 px-2 rounded-lg bg-indigo-600 text-white text-xs font-medium hover:bg-indigo-700 disabled:opacity-40 cursor-pointer shrink-0"
              >
                加入
              </button>
              <button
                type="button"
                onClick={() => {
                  setCreatingCol(false);
                  setNewColName("");
                }}
                className="h-7 px-1 text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X size={12} />
              </button>
            </form>
          )}
        </div>
      </div>

      {/* 3. Archived External Webpage Reader (per-URL attributed) */}
      {archivedWebpages.length > 0 && (
        <div className="rounded-xl border border-sky-200/80 bg-sky-50/40 overflow-hidden">
          <button
            type="button"
            onClick={handleToggleWebpageReader}
            className="w-full px-3 py-2 flex items-center justify-between gap-2 text-xs font-semibold text-sky-900 hover:bg-sky-50/80 cursor-pointer transition-colors"
          >
            <span className="inline-flex items-center gap-1.5 min-w-0">
              <Globe size={13} className="text-sky-600 shrink-0" />
              <span className="truncate">
                已归档外链正文 ({archivedWebpages.length} 篇)
                {archivedWebpages[0]?.title ? ` · ${archivedWebpages[0].title}` : ""}
              </span>
            </span>
            {wpOpen ? <ChevronUp size={14} className="shrink-0" /> : <ChevronDown size={14} className="shrink-0" />}
          </button>

          {wpOpen && (
            <div className="px-3 pb-3 pt-1 border-t border-sky-200/70 bg-white/80 space-y-2">
              {archivedWebpages.length > 1 && (
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {archivedWebpages.map((wp, idx) => (
                    <button
                      key={wp.url}
                      type="button"
                      onClick={() => handleSelectWebpageTab(idx)}
                      className={`px-2 py-0.5 rounded-lg text-[11px] font-medium border cursor-pointer truncate max-w-[220px] ${
                        idx === activeWpIdx
                          ? "bg-sky-600 border-sky-600 text-white"
                          : "bg-slate-50 border-slate-200 text-slate-600 hover:border-sky-300"
                      }`}
                    >
                      {idx + 1}. {wp.title || wp.siteName || wp.url}
                    </button>
                  ))}
                </div>
              )}

              {activeWpMeta && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500">
                    <span className="font-medium text-slate-700 truncate">
                      {activeWpMeta.title || activeWpMeta.siteName}
                    </span>
                    <a
                      href={activeWpMeta.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-sky-600 hover:underline shrink-0"
                    >
                      原文链接 <ExternalLink size={10} />
                    </a>
                  </div>

                  {wpLoadingUrl === activeWpMeta.url ? (
                    <div className="flex items-center gap-1.5 text-xs text-slate-500 py-3">
                      <Loader2 size={13} className="animate-spin text-sky-600" />
                      正在读取归档正文…
                    </div>
                  ) : activeWpData?.error ? (
                    <div className="text-xs text-amber-700">{activeWpData.error}</div>
                  ) : activeWpData?.content ? (
                    <div className="max-h-80 overflow-y-auto rounded-lg border border-slate-200/80 bg-slate-50/70 p-2.5 text-xs text-slate-800 whitespace-pre-wrap break-words leading-6">
                      {activeWpData.content}
                    </div>
                  ) : null}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* 4. 002 Learning Backlink Cards (opt-in local/private knowledge evolution links) */}
      {learningUiEnabled && (bm.learningCount || 0) > 0 && (
        <div className="rounded-xl border border-violet-200/80 bg-violet-50/40 p-3 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-violet-900">
              <Brain size={13} className="text-violet-600" />
              由此推文沉淀的知识决策 ({bm.learningCount})
            </span>
            {onOpenLearningTab && (
              <button
                type="button"
                onClick={() => onOpenLearningTab()}
                className="text-[11px] text-violet-700 hover:text-violet-900 hover:underline cursor-pointer"
              >
                打开知识决策页 →
              </button>
            )}
          </div>

          {backlinksLoading ? (
            <div className="flex items-center gap-1.5 text-xs text-violet-700 py-1">
              <Loader2 size={12} className="animate-spin" /> 加载关联决策…
            </div>
          ) : backlinks.length === 0 ? (
            <div className="text-xs text-slate-500">暂无可见的关联决策</div>
          ) : (
            <div className="space-y-2">
              {backlinks.map((item) => {
                const kid = item.knowledge_id || "";
                const isOpen = expandedKnowledgeId === kid;
                const revs = knowledgeDetails[kid] || [];
                return (
                  <div
                    key={kid || item.created_at}
                    className="rounded-lg border border-violet-200/80 bg-white p-2.5 text-xs space-y-1.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono text-[11px] font-semibold text-violet-700 bg-violet-50 px-1.5 py-0.5 rounded">
                          {kid} v{item.version}
                        </span>
                        <span
                          className={`text-[10px] px-1.5 py-0.5 rounded-full font-medium ${
                            item.state === "withdrawn"
                              ? "bg-slate-100 text-slate-500"
                              : "bg-emerald-50 text-emerald-700"
                          }`}
                        >
                          {item.state === "withdrawn" ? "已撤销" : "当前有效"}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => kid && void toggleBacklinkDetail(kid)}
                        className="text-[11px] text-violet-700 hover:underline cursor-pointer inline-flex items-center gap-0.5"
                      >
                        {isOpen ? "收起演化" : "查看演化"}
                        {isOpen ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                      </button>
                    </div>

                    <p className="text-slate-800 leading-relaxed">{item.summary}</p>

                    {isOpen && (
                      <div className="pt-2 border-t border-slate-100 space-y-1.5">
                        {detailLoadingId === kid ? (
                          <div className="text-[11px] text-slate-500 flex items-center gap-1">
                            <Loader2 size={11} className="animate-spin" /> 读取版本历史…
                          </div>
                        ) : (
                          revs.map((r) => (
                            <div
                              key={`${kid}-v${r.version}`}
                              className="rounded-md bg-slate-50 border border-slate-200/70 p-2 space-y-1"
                            >
                              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                                <span className="font-mono font-semibold text-slate-700">v{r.version}</span>
                                {r.acceptance && (
                                  <span className="px-1.5 py-0.2 rounded bg-blue-50 text-blue-700">
                                    {r.acceptance}
                                  </span>
                                )}
                                {r.practice && (
                                  <span className="px-1.5 py-0.2 rounded bg-amber-50 text-amber-800">
                                    {r.practice}
                                  </span>
                                )}
                                <span className="text-slate-400 ml-auto">{formatMinute(r.created_at)}</span>
                              </div>
                              {r.entry?.conclusion && (
                                <p className="text-slate-800 whitespace-pre-wrap">{r.entry.conclusion}</p>
                              )}
                              {r.reason && <p className="text-[11px] text-slate-500">修订理由：{r.reason}</p>}
                            </div>
                          ))
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
