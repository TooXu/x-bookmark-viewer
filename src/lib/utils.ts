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

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function highlightPlain(escapedText: string, terms: string[]): string {
  if (!terms.length || !escapedText) return escapedText;
  const cleaned = Array.from(new Set(terms.map((t) => t.trim()).filter(Boolean)))
    .sort((a, b) => b.length - a.length)
    .map((t) => escapeRegex(escapeHtml(t)));
  if (!cleaned.length) return escapedText;
  const re = new RegExp(`(${cleaned.join("|")})`, "gi");
  return escapedText.replace(re, '<mark class="search-hit">$1</mark>');
}

export function linkify(text: string, highlightTerms: string[] = []): string {
  if (!text) return "";
  const urlRe = /(https?:\/\/[^\s<]+)/g;
  const parts: string[] = [];
  let lastIndex = 0;
  let m: RegExpExecArray | null;

  while ((m = urlRe.exec(text)) !== null) {
    if (m.index > lastIndex) {
      parts.push(highlightPlain(escapeHtml(text.slice(lastIndex, m.index)), highlightTerms));
    }
    const rawUrl = m[0];
    const safeUrl = escapeHtml(rawUrl);
    const label = highlightPlain(safeUrl, highlightTerms);
    parts.push(
      `<a href="${safeUrl}" target="_blank" rel="noopener noreferrer" class="text-blue-600 hover:underline break-all" onclick="event.stopPropagation()">${label}</a>`
    );
    lastIndex = m.index + rawUrl.length;
  }

  if (lastIndex < text.length) {
    parts.push(highlightPlain(escapeHtml(text.slice(lastIndex)), highlightTerms));
  }
  return parts.join("");
}

export function formatTime(iso: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function formatMinute(iso: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
