import { X } from "lucide-react";
import { useEffect } from "react";

interface Props {
  url: string | null;
  onClose: () => void;
}

export function ImageOverlay({ url, onClose }: Props) {
  useEffect(() => {
    if (!url) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handler);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", handler);
    };
  }, [url, onClose]);

  if (!url) return null;

  return (
    <div
      role="dialog"
      aria-label="大图预览"
      className="fixed inset-0 z-50 bg-black/85 backdrop-blur-xs flex items-center justify-center p-3 sm:p-6 cursor-pointer"
      onClick={onClose}
    >
      <button
        type="button"
        onClick={onClose}
        aria-label="关闭大图"
        className="absolute top-[max(1rem,env(safe-area-inset-top))] right-4 w-10 h-10 flex items-center justify-center rounded-full bg-white/15 hover:bg-white/25 text-white cursor-pointer transition-colors"
      >
        <X size={22} />
      </button>
      <img
        src={url}
        alt="放大预览图"
        className="max-w-[94vw] max-h-[86vh] object-contain rounded-xl shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      />
    </div>
  );
}
