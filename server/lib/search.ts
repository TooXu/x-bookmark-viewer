import type { InternalRankedHit } from "./knowledge-core.js";
import type { MatchField } from "./types";

// MCP groups some fields for compact output. Web displays their individual sources.
export function webMatchFields({ doc, matchedFields, matchedTerms }: InternalRankedHit): MatchField[] {
  const result = new Set<MatchField>();
  const contains = (text: string) => matchedTerms.some(term => text.includes(term));
  for (const field of matchedFields) {
    switch (field) {
      case "quoted_tweet": result.add("quoted"); break;
      case "article_title": result.add("article"); break;
      case "ai_summary": result.add("aiSummary"); break;
      case "note":
        if (contains(doc.noteLower)) result.add("note");
        if (doc.customTagsLower.some(contains)) result.add("customTag");
        break;
      case "meta":
        if (contains(doc.authorLower)) result.add("author");
        if (contains(doc.linksLower) || contains(doc.domainLower)) result.add("link");
        if (doc.topicsLower.some(contains)) result.add("topic");
        break;
      case "enrichment":
        if (contains(doc.webpageTitleLower)) result.add("webpage");
        if (contains(doc.previewTextLower)) result.add("preview");
        if (contains(doc.ocrTextLower)) result.add("ocr");
        break;
      case "text": case "webpage": case "article": case "semantic": result.add(field); break;
    }
  }
  return Array.from(result);
}
