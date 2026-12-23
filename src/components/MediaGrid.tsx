interface Props {
  media: string[];
  maxItems?: number;
  onImageClick: (url: string) => void;
}

export function MediaGrid({ media, maxItems = 4, onImageClick }: Props) {
  if (!media.length) return null;
  const visible = maxItems > 0 ? media.slice(0, maxItems) : media;
  const hiddenCount = media.length - visible.length;

  return (
    <div
      className="grid gap-2 mb-2.5"
      style={{ gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))" }}
    >
      {visible.map((url, i) => (
        <div key={i} className="relative">
          <img
            src={url}
            alt={`书签配图 ${i + 1}`}
            loading="lazy"
            onClick={(e) => {
              e.stopPropagation();
              onImageClick(url);
            }}
            onError={(e) => {
              const parent = (e.target as HTMLImageElement).parentElement;
              if (parent) parent.style.display = "none";
            }}
            className="w-full rounded-xl cursor-pointer object-cover border border-slate-200/80 bg-slate-50"
            style={{ maxHeight: 280 }}
          />
          {hiddenCount > 0 && i === visible.length - 1 && (
            <span className="absolute bottom-2 right-2 px-2 py-0.5 rounded-md bg-slate-900/75 text-white text-xs font-medium pointer-events-none">
              +{hiddenCount}
            </span>
          )}
        </div>
      ))}
    </div>
  );
}
