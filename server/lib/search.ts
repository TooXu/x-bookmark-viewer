import { BookmarkSummary, ContentTypeFilter, MatchField } from "./types";

export interface ParsedQuery {
  positiveTerms: string[];
  excludedTerms: string[];
  authors: string[];
  excludedAuthors: string[];
  domains: string[];
  excludedDomains: string[];
  tags: string[];
  excludedTags: string[];
  typeFilter: ContentTypeFilter | null;
}

export interface SearchableRecord {
  bm: BookmarkSummary;
  textLower: string;
  quotedLower: string;
  authorLower: string;
  bioLower: string;
  linksLower: string;
  domainLower: string;
  topicsLower: string[];
  customTagsLower: string[];
  noteLower: string;
  aiSummaryLower: string;
  articleTitleLower: string;
  articleContentLower: string;
  webpageLower: string;
  previewTextLower: string;
  ocrTextLower: string;
}

export interface MatchResult {
  matched: boolean;
  score: number;
  matchedFields: MatchField[];
}

// Tokenize query supporting quoted phrases ("ai workflow"), exclusions (-crypto),
// and field filters (author:dotey, domain:github.com, tag:AI, type:article).
export function parseQuery(raw: string): ParsedQuery {
  const result: ParsedQuery = {
    positiveTerms: [],
    excludedTerms: [],
    authors: [],
    excludedAuthors: [],
    domains: [],
    excludedDomains: [],
    tags: [],
    excludedTags: [],
    typeFilter: null,
  };
  if (!raw || !raw.trim()) return result;

  const tokenRe = /(-?)(?:(author|from|domain|site|tag|topic|type):)?(?:"([^"]+)"|'([^']+)'|(\S+))/gi;
  let m: RegExpExecArray | null;

  while ((m = tokenRe.exec(raw)) !== null) {
    const neg = m[1] === "-";
    const field = (m[2] || "").toLowerCase();
    const value = (m[3] ?? m[4] ?? m[5] ?? "").trim().toLowerCase();
    if (!value) continue;

    if (field === "author" || field === "from") {
      const clean = value.replace(/^@/, "");
      if (clean) (neg ? result.excludedAuthors : result.authors).push(clean);
    } else if (field === "domain" || field === "site") {
      (neg ? result.excludedDomains : result.domains).push(value);
    } else if (field === "tag" || field === "topic") {
      (neg ? result.excludedTags : result.tags).push(value);
    } else if (field === "type" && !neg) {
      if (value === "article" || value === "长文") result.typeFilter = "article";
      else if (value === "image" || value === "图片") result.typeFilter = "image";
      else if (value === "video" || value === "视频") result.typeFilter = "video";
      else if (value === "link" || value === "外链") result.typeFilter = "link";
    } else if (neg) {
      result.excludedTerms.push(value);
    } else {
      result.positiveTerms.push(value);
    }
  }

  return result;
}

export function matchesContentType(bm: BookmarkSummary, type: ContentTypeFilter): boolean {
  switch (type) {
    case "article":
      return bm.isArticle;
    case "image":
      return bm.hasImage;
    case "video":
      return bm.hasVideo;
    case "link":
      return bm.hasExternalLink;
    case "all":
    default:
      return true;
  }
}

export function matchRecord(rec: SearchableRecord, pq: ParsedQuery): MatchResult {
  const explainedFields = new Set<MatchField>();
  let score = 0;

  if (pq.typeFilter && !matchesContentType(rec.bm, pq.typeFilter)) {
    return { matched: false, score: 0, matchedFields: [] };
  }

  for (const a of pq.authors) {
    if (!rec.authorLower.includes(a)) return { matched: false, score: 0, matchedFields: [] };
    explainedFields.add("author");
    score += 4;
  }
  for (const a of pq.excludedAuthors) {
    if (rec.authorLower.includes(a)) return { matched: false, score: 0, matchedFields: [] };
  }

  for (const d of pq.domains) {
    if (!rec.domainLower.includes(d) && !rec.linksLower.includes(d)) {
      return { matched: false, score: 0, matchedFields: [] };
    }
    explainedFields.add("link");
    score += 3;
  }
  for (const d of pq.excludedDomains) {
    if (rec.domainLower.includes(d) || rec.linksLower.includes(d)) {
      return { matched: false, score: 0, matchedFields: [] };
    }
  }

  for (const t of pq.tags) {
    const hitCustom = rec.customTagsLower.some((ct) => ct.includes(t));
    const hitTopic = rec.topicsLower.some((tp) => tp.includes(t));
    if (!hitCustom && !hitTopic) {
      return { matched: false, score: 0, matchedFields: [] };
    }
    explainedFields.add(hitCustom ? "customTag" : "topic");
    score += hitCustom ? 6 : 3;
  }
  for (const t of pq.excludedTags) {
    if (
      rec.topicsLower.some((tp) => tp.includes(t)) ||
      rec.customTagsLower.some((ct) => ct.includes(t))
    ) {
      return { matched: false, score: 0, matchedFields: [] };
    }
  }

  for (const ex of pq.excludedTerms) {
    if (
      rec.textLower.includes(ex) ||
      rec.quotedLower.includes(ex) ||
      rec.noteLower.includes(ex) ||
      rec.aiSummaryLower.includes(ex) ||
      rec.customTagsLower.some((ct) => ct.includes(ex)) ||
      rec.articleTitleLower.includes(ex) ||
      rec.articleContentLower.includes(ex) ||
      rec.webpageLower.includes(ex) ||
      rec.previewTextLower.includes(ex) ||
      rec.ocrTextLower.includes(ex) ||
      rec.authorLower.includes(ex) ||
      rec.domainLower.includes(ex)
    ) {
      return { matched: false, score: 0, matchedFields: [] };
    }
  }

  for (const term of pq.positiveTerms) {
    let hit = false;

    if (rec.noteLower.includes(term)) {
      hit = true;
      explainedFields.add("note");
      score += 9;
    }

    if (rec.customTagsLower.some((ct) => ct.includes(term))) {
      hit = true;
      explainedFields.add("customTag");
      score += 9;
    }

    if (rec.aiSummaryLower.includes(term)) {
      hit = true;
      explainedFields.add("aiSummary");
      score += 7;
    }

    const hitText = rec.textLower.includes(term);
    if (hitText) {
      hit = true;
      score += 6;
    }

    if (rec.quotedLower.includes(term)) {
      hit = true;
      explainedFields.add("quoted");
      score += 5;
    }

    const hitArticleTitle = rec.articleTitleLower.includes(term);
    const hitArticleContent = !hitArticleTitle && rec.articleContentLower.includes(term);
    if (hitArticleTitle || hitArticleContent) {
      hit = true;
      explainedFields.add("article");
      score += hitArticleTitle ? 7 : 4;
    }

    if (rec.webpageLower.includes(term)) {
      hit = true;
      explainedFields.add("webpage");
      score += 4;
    }

    if (rec.previewTextLower.includes(term)) {
      hit = true;
      explainedFields.add("preview");
      score += 4;
    }

    if (rec.ocrTextLower.includes(term)) {
      hit = true;
      explainedFields.add("ocr");
      score += 4;
    }

    if (rec.authorLower.includes(term)) {
      hit = true;
      if (!hitText) explainedFields.add("author");
      score += 3;
    }
    if (rec.domainLower.includes(term) || rec.linksLower.includes(term)) {
      hit = true;
      if (!hitText) explainedFields.add("link");
      score += 2;
    }

    if (!hit) {
      return { matched: false, score: 0, matchedFields: [] };
    }
  }

  if (pq.positiveTerms.length >= 2) {
    const phrase = pq.positiveTerms.join(" ");
    if (rec.noteLower.includes(phrase)) {
      score += 7;
    } else if (rec.aiSummaryLower.includes(phrase)) {
      score += 6;
    } else if (rec.textLower.includes(phrase) || rec.articleTitleLower.includes(phrase)) {
      score += 5;
    }
  }

  return { matched: true, score, matchedFields: Array.from(explainedFields) };
}
