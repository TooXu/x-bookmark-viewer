import { useState } from "react";
import { Link2, ExternalLink } from "lucide-react";
import type { PreviewData } from "../lib/types";
import { truncateUrl } from "../lib/utils";

interface Props {
  link: string;
}

export function LinkPreview({ link }: Props) {
  const [data, setData] = useState<PreviewData | null>(null);
  const [loading, setLoading] = useState(false);

  const load = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (data?.title) {
      window.open(link, "_blank", "noopener,noreferrer");
      return;
    }
    if (data || loading) return;
    setLoading(true);
    try {
      const res = await fetch(`/api/preview?url=${encodeURIComponent(link)}`);
      setData(await res.json());
    } catch {
      setData({ error: "Preview failed" });
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      onClick={load}
      className="bg-slate-50/80 border border-slate-200/80 rounded-xl px-3 py-2 mt-2 cursor-pointer hover:border-blue-300 hover:bg-blue-50/30 transition-colors text-sm"
    >
      {loading ? (
        <div className="flex items-center gap-2 text-slate-500 text-xs">
          <div className="w-3 h-3 border-2 border-slate-300 border-t-blue-600 rounded-full animate-spin" />
          正在加载链接预览...
        </div>
      ) : data?.error ? (
        <span className="text-slate-500 text-xs">{data.error}</span>
      ) : data?.title ? (
        <div>
          <div className="flex items-center gap-2">
            {data.image && <img src={data.image} alt="" className="w-4 h-4 rounded-sm object-cover" />}
            <span className="font-semibold text-blue-600 truncate">{data.title}</span>
            <ExternalLink size={12} className="text-slate-400 shrink-0" />
          </div>
          {data.description && (
            <p className="text-slate-600 mt-1 text-xs line-clamp-2">{data.description}</p>
          )}
          <p className="text-slate-500 mt-0.5 text-[11px]">{data.site || new URL(link).hostname}</p>
        </div>
      ) : (
        <div className="flex items-center gap-2 text-slate-600 text-xs">
          <Link2 size={14} className="text-slate-400 shrink-0" />
          <span className="truncate">{truncateUrl(link)}</span>
          <span className="ml-auto text-[11px] text-slate-400 shrink-0">点击预览</span>
        </div>
      )}
    </div>
  );
}
