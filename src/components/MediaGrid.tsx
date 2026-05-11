interface Props {
  media: string[];
  onImageClick: (url: string) => void;
}

export function MediaGrid({ media, onImageClick }: Props) {
  if (!media.length) return null;
  return (
    <div className="grid gap-2 mb-2" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))" }}>
      {media.slice(0, 4).map((url, i) => (
        <img
          key={i}
          src={url}
          alt=""
          loading="lazy"
          onClick={() => onImageClick(url)}
          onError={e => { (e.target as HTMLImageElement).style.display = "none"; }}
          className="w-full rounded-md cursor-pointer object-cover border border-gray-200"
          style={{ maxHeight: 280 }}
        />
      ))}
    </div>
  );
}
