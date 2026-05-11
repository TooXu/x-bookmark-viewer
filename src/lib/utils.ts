export function fmtNum(n: number): string {
  return n >= 1000 ? (n / 1000).toFixed(1) + "k" : String(n);
}

export function truncateUrl(u: string): string {
  try {
    const p = new URL(u);
    return p.hostname + p.pathname.slice(0, 40) + (p.pathname.length > 40 ? "..." : "");
  } catch {
    return u.slice(0, 60);
  }
}

export function linkify(text: string): string {
  return text.replace(
    /(https?:\/\/[^\s<]+)/g,
    '<a href="$1" target="_blank" rel="noopener" style="color:#0969da">$1</a>'
  );
}

export function formatTime(iso: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
