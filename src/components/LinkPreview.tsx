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

  const load = async () => {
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
      onClick={data?.title ? () => window.open(link, "_blank") : load}
      className="bg-gray-50 border border-gray-200 rounded-md px-3 py-2 mt-2 cursor-pointer hover:border-blue-300 transition-colors text-sm"
    >
      {loading ? (
        <div className="flex items-center gap-2 text-gray-400">
          <div className="w-3 h-3 border-2 border-gray-300 border-t-blue-500 rounded-full animate-spin" />
          Loading preview...
        </div>
      ) : data?.error ? (
        <span className="text-gray-400 text-xs">{data.error}</span>
      ) : data?.title ? (
        <div>
          <div className="flex items-center gap-2">
            {data.image && <img src={data.image} alt="" className="w-4 h-4 rounded-sm" />}
            <span className="font-semibold text-blue-600 truncate">{data.title}</span>
            <ExternalLink size={12} className="text-gray-300 shrink-0" />
          </div>
          {data.description && (
            <p className="text-gray-500 mt-1 text-xs line-clamp-2">{data.description}</p>
          )}
          <p className="text-gray-400 mt-0.5 text-xs">{data.site || new URL(link).hostname}</p>
        </div>
      ) : (
        <div className="flex items-center gap-2 text-gray-400">
          <Link2 size={14} />
          {truncateUrl(link)} — click to preview
        </div>
      )}
    </div>
  );
}
