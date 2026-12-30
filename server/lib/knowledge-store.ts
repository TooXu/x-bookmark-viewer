import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import { DatabaseSync } from "node:sqlite";

const LATEST_SCHEMA_VERSION = 5;
const DEFAULT_RETENTION_DAYS = 30;
const ID_RE = /^[A-Za-z0-9_-]{1,96}$/;
const PROJECT_SCOPE_RE = /^project:[A-Za-z0-9_-]{1,80}$/;
const INTENT_RE = /^(\*|[a-z0-9][a-z0-9_:-]{0,63})$/;

export type StoreErrorCode =
  | "INVALID_INPUT"
  | "DISABLED"
  | "RECORDING_DISABLED"
  | "NOT_FOUND"
  | "ID_CONFLICT"
  | "IDEMPOTENCY_CONFLICT"
  | "VERSION_CONFLICT"
  | "DUPLICATE_ENTRY"
  | "SOURCE_NOT_FOUND"
  | "SIGNAL_REQUIRED"
  | "UNDO_CONFLICT"
  | "ALREADY_UNDONE"
  | "BUSY"
  | "STORE_UNAVAILABLE";

export class StoreError extends Error {
  readonly code: StoreErrorCode;
  readonly retryable: boolean;
  readonly currentVersion?: number;
  readonly conflictingIds?: string[];
  readonly existingId?: string;

  constructor(
    code: StoreErrorCode,
    message: string,
    opts: {
      retryable?: boolean;
      currentVersion?: number;
      conflictingIds?: string[];
      existingId?: string;
    } = {}
  ) {
    super(message);
    this.name = "StoreError";
    this.code = code;
    this.retryable = opts.retryable ?? (code === "BUSY" || code === "STORE_UNAVAILABLE");
    this.currentVersion = opts.currentVersion;
    this.conflictingIds = opts.conflictingIds;
    this.existingId = opts.existingId;
  }

  toPayload() {
    return {
      code: this.code,
      message: this.message,
      retryable: this.retryable,
      ...(this.currentVersion !== undefined ? { current_version: this.currentVersion } : {}),
      ...(this.conflictingIds?.length ? { conflicting_ids: this.conflictingIds } : {}),
      ...(this.existingId ? { existing_id: this.existingId } : {}),
    };
  }
}

export type TurnKind =
  | "question"
  | "initial_answer"
  | "objection"
  | "constraint"
  | "revision"
  | "confirmation"
  | "practice"
  | "rejection";

export type AcceptanceState = "pending" | "confirmed" | "rejected";
export type EvidenceState = "unverified" | "partially_supported" | "supported" | "verified";
export type PracticeState = "untested" | "succeeded" | "failed";
export type SourceKind = "bookmark" | "user" | "discussion" | "experiment" | "external" | "inference";
export type LearnDelta = "create" | "extend" | "supersede" | "no_change";
export type AliasRelation = "synonym" | "related" | "remedy";
export type FeedbackDirection = "positive" | "negative";

export interface AliasInput {
  intent?: string;
  term: string;
  expansion: string;
  relation: AliasRelation;
}

export interface FeedbackInput {
  intent: string;
  tweet_id: string;
  direction: FeedbackDirection;
  reason: string;
  signal_id?: string;
}

export interface TurnInput {
  interaction_id?: string;
  sequence?: number;
  kind: TurnKind;
  summary: string;
}

export interface RejectedOption {
  option: string;
  reason: string;
}

export interface SourceInput {
  kind: SourceKind;
  tweet_id?: string;
  locator?: string;
  claim: string;
  detail?: string;
  url?: string;
}

export interface ResolvedSource {
  kind: SourceKind;
  tweet_id?: string;
  author_handle?: string;
  url?: string;
  locator?: string;
  claim: string;
  detail?: string;
}

export interface EntryInput {
  question: string;
  conclusion: string;
  acceptance: AcceptanceState;
  evidence: EvidenceState;
  practice: PracticeState;
  topics?: string[];
  initial_solution?: string;
  user_note?: string;
  verification?: string;
  practice_note?: string;
  objections?: string[];
  constraints?: string[];
  applies_when?: string[];
  excludes?: string[];
  rejected_options?: RejectedOption[];
  sources: SourceInput[];
}

export interface StoredEntrySnapshot extends Omit<EntryInput, "sources"> {
  topics: string[];
}

export interface BookmarkLookup {
  id: string;
  authorHandle: string;
  url: string;
}

export interface ToolTraceInput {
  kind: "search" | "browse" | "get";
  session_id?: string;
  discussion_id?: string;
  interaction_id?: string;
  scope?: string;
  sequence?: number;
  query?: string;
  filters?: Record<string, unknown>;
  returned_ids?: string[];
  fetched_ids?: string[];
  offset?: number;
  total?: number;
  status: "ok" | "zero_hit" | "error";
  duration_ms: number;
}

export interface ToolTraceReceipt {
  discussion_id: string;
  interaction_id: string;
  sequence: number;
  status: "recorded" | "skipped" | "unavailable";
}

export interface LearnRequest {
  action: "record" | "commit" | "feedback" | "undo";
  request_id: string;
  session_id?: string;
  discussion_id?: string;
  scope?: string;
  record?: boolean;
  delta?: "create" | "extend" | "supersede";
  reason?: string;
  turns?: TurnInput[];
  confirmation_id?: string;
  signal_ids?: string[];
  knowledge_id?: string;
  expected_version?: number;
  entry?: EntryInput;
  aliases?: AliasInput[];
  feedback?: FeedbackInput[];
  target_event_id?: string;
}

export interface LearnReceipt {
  learning_event_id: string;
  discussion_id: string;
  knowledge_id: string | null;
  version: number | null;
  delta: string;
  replayed: boolean;
  undo_of?: string;
  affected: {
    entries: number;
    sources: number;
    turns: number;
    aliases?: number;
    feedback?: number;
  };
}

export interface MemorySearchHit {
  knowledge_id: string;
  version: number;
  scope: string;
  topics: string[];
  question: string;
  snippet: string;
  role: "decision" | "caution";
  acceptance: AcceptanceState;
  evidence: EvidenceState;
  practice: PracticeState;
  warnings: string[];
  source_tweet_ids: string[];
  updated_at: string;
  score: number;
}

export interface MemorySearchResponse {
  status: "ok" | "disabled" | "unavailable";
  items: MemorySearchHit[];
  has_more: boolean;
}

export interface HistoryQueryParams {
  scope?: string;
  knowledge_id?: string;
  discussion_id?: string;
  learning_event_id?: string;
  tweet_id?: string;
  query?: string;
  version?: number;
  detail?: "summary" | "full";
  limit?: number;
  offset?: number;
}

const PROCESS_DEFAULT_SESSION = `sess_${crypto.randomBytes(6).toString("hex")}`;

function genId(prefix: string): string {
  const ts = Date.now().toString(36);
  const rand = crypto.randomBytes(4).toString("hex");
  return `${prefix}_${ts}${rand}`;
}

function nowIso(): string {
  return new Date().toISOString();
}

function normalizeForDedup(s: string): string {
  return s.normalize("NFC").trim().replace(/\s+/g, " ").toLowerCase();
}

function sanitizeQueryText(raw?: string): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (/(auth_token=|ct0=[a-f0-9]{16}|Bearer\s+\S+|sk-[A-Za-z0-9]{12,}|gh[po]_[A-Za-z0-9]{12,})/i.test(trimmed)) {
    return "[redacted]";
  }
  return Array.from(trimmed).slice(0, 256).join("");
}

function charLen(s: string): number {
  return Array.from(s).length;
}

export function isLearningEnabled(): boolean {
  const v = (process.env.X_LEARNING_MODE || "").trim().toLowerCase();
  return v === "1" || v === "true" || v === "on";
}

export function isLearningUiEnabled(): boolean {
  const v = (process.env.X_LEARNING_UI_ENABLED || "").trim().toLowerCase();
  return v === "1" || v === "true" || v === "on";
}

export function getKnowledgeDbPath(): string {
  const dataDir = process.env.X_DATA_DIR || path.join(os.homedir(), ".fieldtheory/bookmarks");
  return path.join(dataDir, "knowledge.db");
}

export function validateScope(raw?: string): string {
  const scope = (raw || "global").trim();
  if (scope === "global" || PROJECT_SCOPE_RE.test(scope)) {
    return scope;
  }
  throw new StoreError(
    "INVALID_INPUT",
    `无效的 scope '${scope}'，仅允许 'global' 或 'project:<代号>'（字母/数字/下划线/短横线）`
  );
}

export function isScopeAuthorized(scope: string): boolean {
  const raw = (process.env.X_ALLOWED_SCOPES || "").trim();
  if (!raw) return scope === "global";
  const allowed = new Set(
    raw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
  );
  if (allowed.has("*") || allowed.has(scope)) return true;
  if (scope.startsWith("project:") && allowed.has("project:*")) return true;
  return false;
}

function assertValidId(value: string, field: string): void {
  if (!ID_RE.test(value)) {
    throw new StoreError("INVALID_INPUT", `${field} 格式无效，须为 1-96 位 [A-Za-z0-9_-]`);
  }
}

function canonicalStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => canonicalStringify(v)).join(",")}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalStringify(obj[k])}`).join(",")}}`;
}

function hashFingerprint(payload: unknown): string {
  return crypto.createHash("sha256").update(canonicalStringify(payload)).digest("hex");
}

function classifySqliteError(err: unknown): StoreError {
  if (err instanceof StoreError) return err;
  const msg = err instanceof Error ? err.message : String(err);
  if (/SQLITE_BUSY|database is locked/i.test(msg)) {
    return new StoreError("BUSY", "本地知识库暂时被其他进程锁定，请稍后重试", { retryable: true });
  }
  return new StoreError("STORE_UNAVAILABLE", `本地知识库持久化失败: ${msg}`, { retryable: true });
}

let cachedDb: DatabaseSync | null = null;
let cachedDbPath = "";
let lastPurgeAtMs = 0;

export function purgeExpiredInteractionLogs(dbArg?: DatabaseSync): {
  purgedLogs: number;
  purgedDiscussions: number;
} {
  const db = dbArg || openKnowledgeDb();
  const ts = nowIso();
  const logRes = db.prepare("DELETE FROM interaction_logs WHERE expires_at < ?").run(ts);
  const discRes = db
    .prepare(
      `DELETE FROM discussions
       WHERE discussion_id NOT IN (SELECT DISTINCT discussion_id FROM interaction_logs WHERE discussion_id IS NOT NULL)
         AND discussion_id NOT IN (SELECT DISTINCT discussion_id FROM learning_events)`
    )
    .run();
  lastPurgeAtMs = Date.now();
  return {
    purgedLogs: Number(logRes.changes || 0),
    purgedDiscussions: Number(discRes.changes || 0),
  };
}

function maybePurgeExpiredLogs(db: DatabaseSync): void {
  if (Date.now() - lastPurgeAtMs < 60 * 60 * 1000) return;
  try {
    purgeExpiredInteractionLogs(db);
  } catch {
    // non-fatal background cleanup
  }
}

export function closeKnowledgeDb(): void {
  if (cachedDb) {
    try {
      cachedDb.close();
    } catch {
      // ignore close errors
    }
    cachedDb = null;
    cachedDbPath = "";
  }
}

function runMigrations(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);

  const maxRow = db.prepare("SELECT MAX(version) AS v FROM schema_migrations").get() as
    | { v: number | null }
    | undefined;
  const currentVersion = Number(maxRow?.v ?? 0);

  if (currentVersion > LATEST_SCHEMA_VERSION) {
    throw new StoreError(
      "STORE_UNAVAILABLE",
      `数据库 schema 版本 (${currentVersion}) 高于当前程序支持版本 (${LATEST_SCHEMA_VERSION})，已拒绝写入`,
      { retryable: false }
    );
  }

  if (currentVersion < 1) {
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(`
        CREATE TABLE IF NOT EXISTS knowledge_meta (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        );
        INSERT OR IGNORE INTO knowledge_meta (key, value) VALUES ('read_version', '1');
      `);
      db.prepare("INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)").run(
        1,
        "001_knowledge_meta",
        nowIso()
      );
      db.exec("COMMIT");
    } catch (err) {
      try {
        db.exec("ROLLBACK");
      } catch {
        // ignore
      }
      throw err;
    }
  }

  if (currentVersion < 2) {
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(`
        CREATE TABLE IF NOT EXISTS discussions (
          discussion_id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL,
          scope TEXT NOT NULL,
          coverage TEXT NOT NULL DEFAULT 'tools_only',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_discussions_session ON discussions (session_id, updated_at);

        CREATE TABLE IF NOT EXISTS interaction_logs (
          interaction_id TEXT PRIMARY KEY,
          discussion_id TEXT NULL REFERENCES discussions(discussion_id) ON DELETE RESTRICT,
          sequence INTEGER NULL,
          kind TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          created_at TEXT NOT NULL,
          expires_at TEXT NOT NULL
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_interaction_disc_seq
          ON interaction_logs (discussion_id, sequence)
          WHERE discussion_id IS NOT NULL;
        CREATE INDEX IF NOT EXISTS idx_interaction_expires ON interaction_logs (expires_at);

        CREATE TABLE IF NOT EXISTS learning_events (
          learning_event_id TEXT PRIMARY KEY,
          request_id TEXT NOT NULL UNIQUE,
          request_fingerprint TEXT NOT NULL,
          discussion_id TEXT NOT NULL REFERENCES discussions(discussion_id) ON DELETE RESTRICT,
          action TEXT NOT NULL,
          delta TEXT NOT NULL,
          receipt_json TEXT NOT NULL,
          turn_ids_json TEXT NOT NULL,
          signal_ids_json TEXT NOT NULL,
          undo_of TEXT NULL UNIQUE REFERENCES learning_events(learning_event_id),
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_learning_events_disc ON learning_events (discussion_id, created_at);

        CREATE TABLE IF NOT EXISTS knowledge_entries (
          knowledge_id TEXT PRIMARY KEY,
          scope TEXT NOT NULL,
          topics_json TEXT NOT NULL DEFAULT '[]',
          current_version INTEGER NOT NULL,
          head_event_id TEXT NOT NULL REFERENCES learning_events(learning_event_id),
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          deleted_at TEXT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_entries_scope ON knowledge_entries (scope, deleted_at, updated_at);

        CREATE TABLE IF NOT EXISTS knowledge_revisions (
          knowledge_id TEXT NOT NULL REFERENCES knowledge_entries(knowledge_id),
          version INTEGER NOT NULL,
          learning_event_id TEXT NOT NULL REFERENCES learning_events(learning_event_id),
          previous_version INTEGER NULL,
          snapshot_json TEXT NOT NULL,
          reason TEXT NOT NULL,
          created_at TEXT NOT NULL,
          PRIMARY KEY (knowledge_id, version)
        );
        CREATE INDEX IF NOT EXISTS idx_revisions_event ON knowledge_revisions (learning_event_id);

        CREATE TABLE IF NOT EXISTS knowledge_sources (
          knowledge_id TEXT NOT NULL,
          version INTEGER NOT NULL,
          ordinal INTEGER NOT NULL,
          kind TEXT NOT NULL,
          tweet_id TEXT NULL,
          author_handle TEXT NULL,
          url TEXT NULL,
          locator TEXT NULL,
          claim TEXT NOT NULL,
          detail TEXT NULL,
          PRIMARY KEY (knowledge_id, version, ordinal),
          FOREIGN KEY (knowledge_id, version) REFERENCES knowledge_revisions(knowledge_id, version)
        );
        CREATE INDEX IF NOT EXISTS idx_sources_tweet ON knowledge_sources (tweet_id, knowledge_id, version);

        CREATE TABLE IF NOT EXISTS learning_changes (
          learning_event_id TEXT NOT NULL REFERENCES learning_events(learning_event_id),
          object_type TEXT NOT NULL,
          object_id TEXT NOT NULL,
          previous_effective_event_id TEXT NULL,
          before_ref TEXT NULL,
          after_ref TEXT NOT NULL,
          created_at TEXT NOT NULL,
          PRIMARY KEY (learning_event_id, object_type, object_id)
        );
        CREATE INDEX IF NOT EXISTS idx_changes_obj ON learning_changes (object_type, object_id, learning_event_id);
      `);
      db.prepare("INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)").run(
        2,
        "002_interaction_learning_p0",
        nowIso()
      );
      db.exec("COMMIT");
    } catch (err) {
      try {
        db.exec("ROLLBACK");
      } catch {
        // ignore
      }
      throw err;
    }
  }

  if (currentVersion < 3) {
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(`
        CREATE TABLE IF NOT EXISTS query_aliases (
          alias_id TEXT PRIMARY KEY,
          scope TEXT NOT NULL,
          intent TEXT NOT NULL DEFAULT '*',
          term TEXT NOT NULL,
          term_norm TEXT NOT NULL,
          expansion TEXT NOT NULL,
          expansion_norm TEXT NOT NULL,
          relation TEXT NOT NULL,
          head_event_id TEXT NOT NULL REFERENCES learning_events(learning_event_id),
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          deleted_at TEXT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_aliases_scope_intent
          ON query_aliases (scope, deleted_at, intent);
        CREATE INDEX IF NOT EXISTS idx_aliases_term
          ON query_aliases (scope, term_norm);

        CREATE TABLE IF NOT EXISTS retrieval_feedback (
          feedback_id TEXT PRIMARY KEY,
          scope TEXT NOT NULL,
          intent TEXT NOT NULL,
          tweet_id TEXT NOT NULL,
          direction TEXT NOT NULL,
          reason TEXT NOT NULL,
          signal_id TEXT NOT NULL,
          learning_event_id TEXT NOT NULL REFERENCES learning_events(learning_event_id),
          created_at TEXT NOT NULL,
          deleted_at TEXT NULL,
          UNIQUE (learning_event_id, intent, tweet_id)
        );
        CREATE INDEX IF NOT EXISTS idx_feedback_scope_intent
          ON retrieval_feedback (scope, intent, deleted_at, tweet_id);

        CREATE TABLE IF NOT EXISTS webpage_archives (
          url_hash TEXT PRIMARY KEY,
          url TEXT NOT NULL,
          title TEXT NOT NULL DEFAULT '',
          site_name TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL,
          content_chars INTEGER NOT NULL DEFAULT 0,
          error_message TEXT NULL,
          fetched_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_webpage_status ON webpage_archives (status, fetched_at);

        CREATE TABLE IF NOT EXISTS knowledge_chunks (
          chunk_id TEXT PRIMARY KEY,
          tweet_id TEXT NOT NULL,
          source_kind TEXT NOT NULL,
          chunk_index INTEGER NOT NULL DEFAULT 0,
          content_hash TEXT NOT NULL,
          text_excerpt TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_chunks_tweet ON knowledge_chunks (tweet_id);

        CREATE TABLE IF NOT EXISTS chunk_embeddings (
          chunk_id TEXT PRIMARY KEY REFERENCES knowledge_chunks(chunk_id) ON DELETE CASCADE,
          model TEXT NOT NULL,
          dims INTEGER NOT NULL,
          vector BLOB NOT NULL,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_embeddings_model ON chunk_embeddings (model);
      `);
      db.prepare("INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)").run(
        3,
        "003_direction_b_retrieval",
        nowIso()
      );
      db.exec("COMMIT");
    } catch (err) {
      try {
        db.exec("ROLLBACK");
      } catch {
        // ignore
      }
      throw err;
    }
  }

  if (currentVersion < 4) {
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(`
        CREATE TABLE IF NOT EXISTS bookmark_annotations (
          tweet_id TEXT PRIMARY KEY,
          note_md TEXT NOT NULL DEFAULT '',
          summary TEXT NOT NULL DEFAULT '',
          starred INTEGER NOT NULL DEFAULT 0,
          read_status TEXT NOT NULL DEFAULT 'unread',
          source TEXT NOT NULL DEFAULT 'web',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          deleted_at TEXT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_annotations_updated
          ON bookmark_annotations (updated_at);
        CREATE INDEX IF NOT EXISTS idx_annotations_starred
          ON bookmark_annotations (starred, deleted_at);

        CREATE TABLE IF NOT EXISTS note_revisions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tweet_id TEXT NOT NULL,
          previous_note_md TEXT NOT NULL,
          reason TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_note_rev_tweet
          ON note_revisions (tweet_id, created_at DESC);

        CREATE TABLE IF NOT EXISTS bookmark_tags (
          tweet_id TEXT NOT NULL,
          tag TEXT NOT NULL COLLATE NOCASE,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          deleted_at TEXT NULL,
          PRIMARY KEY (tweet_id, tag)
        );
        CREATE INDEX IF NOT EXISTS idx_tags_tag
          ON bookmark_tags (tag, deleted_at);

        CREATE TABLE IF NOT EXISTS collections (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          position INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          deleted_at TEXT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_collections_pos
          ON collections (deleted_at, position, updated_at);

        CREATE TABLE IF NOT EXISTS collection_items (
          collection_id TEXT NOT NULL REFERENCES collections(id),
          tweet_id TEXT NOT NULL,
          position INTEGER NOT NULL DEFAULT 0,
          added_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          deleted_at TEXT NULL,
          PRIMARY KEY (collection_id, tweet_id)
        );
        CREATE INDEX IF NOT EXISTS idx_collection_items_tweet
          ON collection_items (tweet_id, deleted_at);
      `);
      db.prepare("INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)").run(
        4,
        "004_phase2_annotations_collections",
        nowIso()
      );
      db.exec("COMMIT");
    } catch (err) {
      try {
        db.exec("ROLLBACK");
      } catch {
        // ignore
      }
      throw err;
    }
  }

  if (currentVersion < 5) {
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(`
        CREATE TABLE IF NOT EXISTS bookmark_ai_summaries (
          tweet_id TEXT PRIMARY KEY,
          one_liner TEXT NOT NULL,
          key_points_json TEXT NOT NULL DEFAULT '[]',
          keywords_json TEXT NOT NULL DEFAULT '[]',
          value_note TEXT NOT NULL DEFAULT '',
          model TEXT NOT NULL,
          source_hash TEXT NOT NULL,
          image_count INTEGER NOT NULL DEFAULT 0,
          input_sources_json TEXT NOT NULL DEFAULT '[]',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          deleted_at TEXT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_ai_summaries_updated
          ON bookmark_ai_summaries (updated_at DESC);
      `);
      db.prepare("INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)").run(
        5,
        "005_bookmark_ai_summaries",
        nowIso()
      );
      db.exec("COMMIT");
    } catch (err) {
      try {
        db.exec("ROLLBACK");
      } catch {
        // ignore
      }
      throw err;
    }
  }
}

export function openKnowledgeDb(): DatabaseSync {
  const dbPath = getKnowledgeDbPath();
  if (cachedDb && cachedDbPath === dbPath) {
    return cachedDb;
  }
  closeKnowledgeDb();

  try {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    const db = new DatabaseSync(dbPath);
    db.exec("PRAGMA journal_mode = WAL;");
    db.exec("PRAGMA foreign_keys = ON;");
    db.exec("PRAGMA busy_timeout = 5000;");
    runMigrations(db);
    maybePurgeExpiredLogs(db);
    cachedDb = db;
    cachedDbPath = dbPath;
    return db;
  } catch (err) {
    throw classifySqliteError(err);
  }
}

/**
 * Pure read-only DB accessor that NEVER creates, migrates, or writes to `knowledge.db`.
 * If `knowledge.db` does not exist yet, returns `missingFallback` immediately so
 * read-only baseline modes (`X_LEARNING_MODE=0`) leave the data directory untouched.
 */
function withExistingKnowledgeDbReadOnly<T>(
  missingFallback: T,
  fn: (db: DatabaseSync) => T,
  errorFallback: T = missingFallback
): T {
  const dbPath = getKnowledgeDbPath();
  if (cachedDb && cachedDbPath === dbPath) {
    try {
      return fn(cachedDb);
    } catch {
      return errorFallback;
    }
  }
  if (!fs.existsSync(dbPath)) {
    return missingFallback;
  }
  let roDb: DatabaseSync | null = null;
  try {
    roDb = new DatabaseSync(dbPath, { readOnly: true });
    roDb.exec("PRAGMA busy_timeout = 5000;");
    return fn(roDb);
  } catch {
    return errorFallback;
  } finally {
    if (roDb) {
      try {
        roDb.close();
      } catch {
        // ignore close errors
      }
    }
  }
}

function bumpReadVersion(db: DatabaseSync): void {
  const row = db.prepare("SELECT value FROM knowledge_meta WHERE key = 'read_version'").get() as
    | { value: string }
    | undefined;
  const next = (Number.parseInt(row?.value || "1", 10) || 1) + 1;
  db.prepare(
    "INSERT INTO knowledge_meta (key, value) VALUES ('read_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
  ).run(String(next));
}

export function getReadVersion(): number {
  return withExistingKnowledgeDbReadOnly(0, (db) => {
    const row = db.prepare("SELECT value FROM knowledge_meta WHERE key = 'read_version'").get() as
      | { value: string }
      | undefined;
    return Number.parseInt(row?.value || "1", 10) || 1;
  });
}

function computeExpiryIso(): string {
  const days = Math.max(1, Number(process.env.X_TRACE_RETENTION_DAYS || DEFAULT_RETENTION_DAYS));
  return new Date(Date.now() + days * 24 * 3600 * 1000).toISOString();
}

function ensureDiscussion(
  db: DatabaseSync,
  discussionId: string,
  sessionId: string,
  scope: string,
  ts: string
): void {
  const existing = db
    .prepare("SELECT session_id, scope FROM discussions WHERE discussion_id = ?")
    .get(discussionId) as { session_id: string; scope: string } | undefined;

  if (existing) {
    if (existing.scope !== scope) {
      throw new StoreError(
        "ID_CONFLICT",
        `discussion_id '${discussionId}' 已绑定到 scope '${existing.scope}'，不能变更为 '${scope}'`
      );
    }
    if (existing.session_id !== sessionId) {
      throw new StoreError(
        "ID_CONFLICT",
        `discussion_id '${discussionId}' 已绑定到其他会话 '${existing.session_id}'，不同会话不得共用同一讨论`
      );
    }
    db.prepare("UPDATE discussions SET updated_at = ? WHERE discussion_id = ?").run(ts, discussionId);
    return;
  }

  db.prepare(
    "INSERT INTO discussions (discussion_id, session_id, scope, coverage, created_at, updated_at) VALUES (?, ?, ?, 'tools_only', ?, ?)"
  ).run(discussionId, sessionId, scope, ts, ts);
}

function nextSequence(db: DatabaseSync, discussionId: string, minStart = 1): number {
  const row = db
    .prepare("SELECT MAX(sequence) AS m FROM interaction_logs WHERE discussion_id = ?")
    .get(discussionId) as { m: number | null } | undefined;
  return Math.max(minStart, (row?.m ?? 0) + 1);
}

function stripTraceVolatileFields(payloadJson: string): string {
  try {
    const parsed = JSON.parse(payloadJson) as Record<string, unknown>;
    delete parsed.duration_ms;
    return canonicalStringify(parsed);
  } catch {
    return payloadJson;
  }
}

export function recordToolTrace(input: ToolTraceInput): ToolTraceReceipt {
  if (!isLearningEnabled()) {
    return {
      discussion_id: input.discussion_id || "",
      interaction_id: input.interaction_id || "",
      sequence: input.sequence || 0,
      status: "skipped",
    };
  }

  const scope = validateScope(input.scope);
  if (!isScopeAuthorized(scope)) {
    return {
      discussion_id: "",
      interaction_id: "",
      sequence: 0,
      status: "skipped",
    };
  }

  const sessionId = (input.session_id || PROCESS_DEFAULT_SESSION).trim();
  const discussionId = (input.discussion_id || genId("disc")).trim();
  const interactionId = (input.interaction_id || genId("int")).trim();

  assertValidId(sessionId, "session_id");
  assertValidId(discussionId, "discussion_id");
  assertValidId(interactionId, "interaction_id");
  if (input.sequence !== undefined && (!Number.isInteger(input.sequence) || input.sequence <= 0)) {
    throw new StoreError("INVALID_INPUT", "sequence 必须为正整数");
  }

  const payloadObj = {
    tool: input.kind,
    ...(input.query !== undefined ? { query: sanitizeQueryText(input.query) } : {}),
    ...(input.filters && Object.keys(input.filters).length > 0 ? { filters: input.filters } : {}),
    ...(input.returned_ids ? { returned_ids: input.returned_ids.slice(0, 50) } : {}),
    ...(input.fetched_ids ? { fetched_ids: input.fetched_ids.slice(0, 50) } : {}),
    ...(input.offset !== undefined ? { offset: input.offset } : {}),
    ...(input.total !== undefined ? { total: input.total } : {}),
    status: input.status,
    duration_ms: Math.max(0, Math.round(input.duration_ms)),
  };
  const payloadJson = canonicalStringify(payloadObj);

  try {
    const db = openKnowledgeDb();
    db.exec("BEGIN IMMEDIATE");
    try {
      const ts = nowIso();
      ensureDiscussion(db, discussionId, sessionId, scope, ts);

      const existing = db
        .prepare("SELECT discussion_id, sequence, kind, payload_json FROM interaction_logs WHERE interaction_id = ?")
        .get(interactionId) as
        | { discussion_id: string | null; sequence: number | null; kind: string; payload_json: string }
        | undefined;

      if (existing) {
        if (
          existing.discussion_id === discussionId &&
          existing.kind === input.kind &&
          stripTraceVolatileFields(existing.payload_json) === stripTraceVolatileFields(payloadJson)
        ) {
          db.exec("COMMIT");
          return {
            discussion_id: discussionId,
            interaction_id: interactionId,
            sequence: existing.sequence ?? 1,
            status: "recorded",
          };
        }
        throw new StoreError("ID_CONFLICT", `interaction_id '${interactionId}' 已存在且载荷或讨论归属不一致`);
      }

      // Reserve slot 1 on a fresh discussion so an auto-sequenced initial 'question' turn
      // submitted later can naturally precede the first search/get trace (1: question, 2: search...).
      const seq = input.sequence ?? nextSequence(db, discussionId, 2);
      const seqCollision = db
        .prepare("SELECT interaction_id FROM interaction_logs WHERE discussion_id = ? AND sequence = ?")
        .get(discussionId, seq) as { interaction_id: string } | undefined;
      if (seqCollision) {
        throw new StoreError(
          "ID_CONFLICT",
          `discussion '${discussionId}' 中 sequence=${seq} 已被 '${seqCollision.interaction_id}' 占用`
        );
      }

      db.prepare(
        "INSERT INTO interaction_logs (interaction_id, discussion_id, sequence, kind, payload_json, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
      ).run(interactionId, discussionId, seq, input.kind, payloadJson, ts, computeExpiryIso());

      db.exec("COMMIT");
      return {
        discussion_id: discussionId,
        interaction_id: interactionId,
        sequence: seq,
        status: "recorded",
      };
    } catch (err) {
      try {
        db.exec("ROLLBACK");
      } catch {
        // ignore
      }
      throw err;
    }
  } catch (err) {
    throw classifySqliteError(err);
  }
}

function validateTopics(topics?: string[]): string[] {
  if (!topics || topics.length === 0) return [];
  if (topics.length > 8) {
    throw new StoreError("INVALID_INPUT", "topics 最多允许 8 个标签");
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of topics) {
    const clean = raw.trim();
    if (!clean || charLen(clean) > 64) {
      throw new StoreError("INVALID_INPUT", "每项 topic 须为 1-64 个非空字符");
    }
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(clean);
    }
  }
  return out;
}

function validateEntryAndResolveSources(
  entry: EntryInput,
  resolveBookmark: (tweetId: string) => BookmarkLookup | null,
  previousSources?: ResolvedSource[]
): { snapshot: StoredEntrySnapshot; sources: ResolvedSource[] } {
  const question = entry.question.trim();
  const conclusion = entry.conclusion.trim();
  if (!question || charLen(question) > 500) {
    throw new StoreError("INVALID_INPUT", "entry.question 须为 1-500 字符");
  }
  if (!conclusion || charLen(conclusion) > 4000) {
    throw new StoreError("INVALID_INPUT", "entry.conclusion 须为 1-4000 字符");
  }
  if (entry.evidence === "verified" && !entry.verification?.trim()) {
    throw new StoreError("INVALID_INPUT", "evidence='verified' 时必须提供 entry.verification 核验说明");
  }
  if (entry.practice !== "untested" && !entry.practice_note?.trim()) {
    throw new StoreError("INVALID_INPUT", "practice 非 'untested' 时必须提供 entry.practice_note 实践记录");
  }
  if (!entry.sources || entry.sources.length === 0 || entry.sources.length > 20) {
    throw new StoreError("INVALID_INPUT", "entry.sources 须包含 1-20 条来源依据");
  }

  const prevBookmarkMap = new Map<string, ResolvedSource>();
  for (const s of previousSources || []) {
    if (s.kind === "bookmark" && s.tweet_id) {
      prevBookmarkMap.set(s.tweet_id, s);
    }
  }

  const resolvedSources: ResolvedSource[] = [];
  let hasNonInference = false;

  for (const src of entry.sources) {
    const claim = src.claim.trim();
    if (!claim || charLen(claim) > 500) {
      throw new StoreError("INVALID_INPUT", "source.claim 须为 1-500 字符");
    }
    if (src.kind !== "inference") hasNonInference = true;

    if (src.kind === "bookmark") {
      const tid = (src.tweet_id || "").trim();
      if (!tid) {
        throw new StoreError("INVALID_INPUT", "bookmark 来源必须提供 tweet_id");
      }
      const bm = resolveBookmark(tid);
      if (bm) {
        resolvedSources.push({
          kind: "bookmark",
          tweet_id: bm.id,
          author_handle: bm.authorHandle,
          url: bm.url,
          locator: src.locator?.trim() || "text",
          claim,
        });
      } else if (prevBookmarkMap.has(tid)) {
        const prev = prevBookmarkMap.get(tid)!;
        resolvedSources.push({
          kind: "bookmark",
          tweet_id: tid,
          author_handle: prev.author_handle,
          url: prev.url,
          locator: src.locator?.trim() || prev.locator || "text",
          claim,
        });
      } else {
        throw new StoreError("SOURCE_NOT_FOUND", `未在本地书签库中找到 tweet_id '${tid}'`);
      }
    } else {
      const detail = (src.detail || "").trim();
      if (!detail || charLen(detail) > 500) {
        throw new StoreError("INVALID_INPUT", `${src.kind} 来源必须提供 1-500 字符的 detail 说明依据`);
      }
      if (src.kind === "external" && !src.url?.trim()) {
        throw new StoreError("INVALID_INPUT", "external 来源必须提供 url");
      }
      resolvedSources.push({
        kind: src.kind,
        claim,
        detail,
        ...(src.url?.trim() ? { url: src.url.trim() } : {}),
      });
    }
  }

  if (!hasNonInference && (entry.evidence === "supported" || entry.evidence === "verified")) {
    throw new StoreError("INVALID_INPUT", "仅含 inference 推断来源时，evidence 不得标为 supported 或 verified");
  }

  const checkOptStr = (val: string | undefined, max: number, name: string): string | undefined => {
    if (val === undefined) return undefined;
    const t = val.trim();
    if (!t) return undefined;
    if (charLen(t) > max) throw new StoreError("INVALID_INPUT", `${name} 不能超过 ${max} 字符`);
    return t;
  };

  const checkStrList = (arr: string[] | undefined, name: string): string[] | undefined => {
    if (!arr || arr.length === 0) return undefined;
    if (arr.length > 10) throw new StoreError("INVALID_INPUT", `${name} 最多允许 10 项`);
    return arr.map((item) => {
      const t = item.trim();
      if (!t || charLen(t) > 300) throw new StoreError("INVALID_INPUT", `${name} 每项须为 1-300 字符`);
      return t;
    });
  };

  const rejectedOptions =
    entry.rejected_options && entry.rejected_options.length > 0
      ? (() => {
          if (entry.rejected_options.length > 10) {
            throw new StoreError("INVALID_INPUT", "rejected_options 最多允许 10 项");
          }
          return entry.rejected_options.map((r) => {
            const option = r.option.trim();
            const reason = r.reason.trim();
            if (!option || charLen(option) > 300 || !reason || charLen(reason) > 300) {
              throw new StoreError("INVALID_INPUT", "rejected_options 每项的 option 和 reason 须为 1-300 字符");
            }
            return { option, reason };
          });
        })()
      : undefined;

  const snapshot: StoredEntrySnapshot = {
    question,
    conclusion,
    acceptance: entry.acceptance,
    evidence: entry.evidence,
    practice: entry.practice,
    topics: validateTopics(entry.topics),
    ...(checkOptStr(entry.initial_solution, 1000, "initial_solution")
      ? { initial_solution: checkOptStr(entry.initial_solution, 1000, "initial_solution") }
      : {}),
    ...(checkOptStr(entry.user_note, 1000, "user_note")
      ? { user_note: checkOptStr(entry.user_note, 1000, "user_note") }
      : {}),
    ...(checkOptStr(entry.verification, 1000, "verification")
      ? { verification: checkOptStr(entry.verification, 1000, "verification") }
      : {}),
    ...(checkOptStr(entry.practice_note, 1000, "practice_note")
      ? { practice_note: checkOptStr(entry.practice_note, 1000, "practice_note") }
      : {}),
    ...(checkStrList(entry.objections, "objections")
      ? { objections: checkStrList(entry.objections, "objections") }
      : {}),
    ...(checkStrList(entry.constraints, "constraints")
      ? { constraints: checkStrList(entry.constraints, "constraints") }
      : {}),
    ...(checkStrList(entry.applies_when, "applies_when")
      ? { applies_when: checkStrList(entry.applies_when, "applies_when") }
      : {}),
    ...(checkStrList(entry.excludes, "excludes")
      ? { excludes: checkStrList(entry.excludes, "excludes") }
      : {}),
    ...(rejectedOptions ? { rejected_options: rejectedOptions } : {}),
  };

  return { snapshot, sources: resolvedSources };
}

function insertTurnsInTx(
  db: DatabaseSync,
  discussionId: string,
  turns: TurnInput[],
  ts: string
): { insertedIds: string[]; allTurnRows: { interaction_id: string; kind: TurnKind }[] } {
  if (turns.length === 0 || turns.length > 20) {
    throw new StoreError("INVALID_INPUT", "turns 须为 1-20 个片段");
  }

  const insertedIds: string[] = [];
  const allTurnRows: { interaction_id: string; kind: TurnKind }[] = [];
  const expiresAt = computeExpiryIso();

  for (let idx = 0; idx < turns.length; idx++) {
    const turn = turns[idx];
    const summary = turn.summary.trim();
    if (!summary || charLen(summary) > 500) {
      throw new StoreError("INVALID_INPUT", "turn.summary 须为 1-500 字符");
    }

    const interactionId = (turn.interaction_id || genId("turn")).trim();
    assertValidId(interactionId, "turn.interaction_id");
    if (turn.sequence !== undefined && (!Number.isInteger(turn.sequence) || turn.sequence <= 0)) {
      throw new StoreError("INVALID_INPUT", "turn.sequence 必须为正整数");
    }

    const payloadJson = canonicalStringify({ kind: turn.kind, summary });
    const existing = db
      .prepare("SELECT discussion_id, kind, payload_json FROM interaction_logs WHERE interaction_id = ?")
      .get(interactionId) as
      | { discussion_id: string | null; kind: string; payload_json: string }
      | undefined;

    if (existing) {
      if (
        existing.discussion_id === discussionId &&
        existing.kind === `turn:${turn.kind}` &&
        existing.payload_json === payloadJson
      ) {
        allTurnRows.push({ interaction_id: interactionId, kind: turn.kind });
        continue;
      }
      throw new StoreError("ID_CONFLICT", `turn interaction_id '${interactionId}' 与既有记录冲突`);
    }

    let seq: number;
    if (turn.sequence !== undefined) {
      seq = turn.sequence;
    } else if (idx === 0 && turn.kind === "question") {
      const slot1 = db
        .prepare("SELECT interaction_id FROM interaction_logs WHERE discussion_id = ? AND sequence = 1")
        .get(discussionId) as { interaction_id: string } | undefined;
      seq = slot1 ? nextSequence(db, discussionId) : 1;
    } else {
      seq = nextSequence(db, discussionId);
    }
    const seqHit = db
      .prepare("SELECT interaction_id FROM interaction_logs WHERE discussion_id = ? AND sequence = ?")
      .get(discussionId, seq) as { interaction_id: string } | undefined;
    if (seqHit) {
      throw new StoreError(
        "ID_CONFLICT",
        `discussion '${discussionId}' 中 sequence=${seq} 已被 '${seqHit.interaction_id}' 占用`
      );
    }

    db.prepare(
      "INSERT INTO interaction_logs (interaction_id, discussion_id, sequence, kind, payload_json, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
    ).run(interactionId, discussionId, seq, `turn:${turn.kind}`, payloadJson, ts, expiresAt);

    insertedIds.push(interactionId);
    allTurnRows.push({ interaction_id: interactionId, kind: turn.kind });
  }

  db.prepare(
    "UPDATE discussions SET coverage = CASE WHEN coverage = 'tools_only' THEN 'summarized' ELSE coverage END, updated_at = ? WHERE discussion_id = ?"
  ).run(ts, discussionId);

  return { insertedIds, allTurnRows };
}

function getConsumedSignalIds(db: DatabaseSync, discussionId: string): Set<string> {
  // Per spec: any successful primary commit or feedback event's signals remain consumed even if undone.
  const rows = db
    .prepare(
      "SELECT signal_ids_json FROM learning_events WHERE discussion_id = ? AND action IN ('commit', 'feedback')"
    )
    .all(discussionId) as { signal_ids_json: string }[];
  const used = new Set<string>();
  for (const r of rows) {
    try {
      const arr = JSON.parse(r.signal_ids_json) as string[];
      for (const s of arr) used.add(s);
    } catch {
      // ignore
    }
  }
  return used;
}

function getUndoneRecordTurnIds(db: DatabaseSync, discussionId: string): Set<string> {
  const rows = db
    .prepare(
      `SELECT e.turn_ids_json
       FROM learning_events e
       JOIN learning_events u ON u.undo_of = e.learning_event_id
       WHERE e.discussion_id = ? AND e.action = 'record'`
    )
    .all(discussionId) as { turn_ids_json: string }[];
  const undone = new Set<string>();
  for (const r of rows) {
    try {
      const arr = JSON.parse(r.turn_ids_json) as string[];
      for (const id of arr) undone.add(id);
    } catch {
      // ignore
    }
  }
  return undone;
}

export function executeLearn(
  req: LearnRequest,
  resolveBookmark: (tweetId: string) => BookmarkLookup | null
): LearnReceipt {
  if (!isLearningEnabled()) {
    throw new StoreError("DISABLED", "本地学习模式未启用（需设置 X_LEARNING_MODE=1）");
  }
  if (req.record === false) {
    throw new StoreError("RECORDING_DISABLED", "本次请求已指定 record=false，拒绝写入");
  }

  const requestId = req.request_id.trim();
  assertValidId(requestId, "request_id");

  const scope = validateScope(req.scope);
  if (!isScopeAuthorized(scope)) {
    throw new StoreError("RECORDING_DISABLED", `当前本机未授权写入 scope '${scope}'`);
  }

  const sessionId = (req.session_id || PROCESS_DEFAULT_SESSION).trim();
  assertValidId(sessionId, "session_id");
  if (req.discussion_id) assertValidId(req.discussion_id.trim(), "discussion_id");

  // Compute semantic fingerprint (excluding response_format and omitted auto-IDs)
  const fingerprint = hashFingerprint({
    action: req.action,
    scope,
    discussion_id: req.discussion_id?.trim() || null,
    delta: req.delta || null,
    reason: req.reason?.trim() || null,
    turns: req.turns || null,
    confirmation_id: req.confirmation_id?.trim() || null,
    signal_ids: req.signal_ids || null,
    knowledge_id: req.knowledge_id?.trim() || null,
    expected_version: req.expected_version ?? null,
    entry: req.entry || null,
    aliases: req.aliases || null,
    feedback: req.feedback || null,
    target_event_id: req.target_event_id?.trim() || null,
  });

  try {
    const db = openKnowledgeDb();
    db.exec("BEGIN IMMEDIATE");
    try {
      // 1. Idempotency check (always precedes version/undo checks)
      const existingEvent = db
        .prepare("SELECT request_fingerprint, receipt_json FROM learning_events WHERE request_id = ?")
        .get(requestId) as { request_fingerprint: string; receipt_json: string } | undefined;

      if (existingEvent) {
        if (existingEvent.request_fingerprint !== fingerprint) {
          throw new StoreError(
            "IDEMPOTENCY_CONFLICT",
            `request_id '${requestId}' 已被不同请求内容使用；重试须复用原请求载荷，新操作请更换 request_id`
          );
        }
        const saved = JSON.parse(existingEvent.receipt_json) as LearnReceipt;
        db.exec("COMMIT");
        return { ...saved, replayed: true };
      }

      const ts = nowIso();
      const discussionId = (req.discussion_id || genId("disc")).trim();
      ensureDiscussion(db, discussionId, sessionId, scope, ts);
      const eventId = genId("evt");

      const applyAuxiliaryP1InTx = (
        turnRows: { interaction_id: string; kind: TurnKind }[],
        extraVerifiedSignals: Set<string>,
        priorConsumed: Set<string>,
        undoneTurnSet: Set<string>
      ): {
        prepareAliases: () => number;
        prepareFeedback: () => number;
        usedSignals: string[];
      } => {
        const aliasInputs = req.aliases || [];
        const feedbackInputs = req.feedback || [];
        if (aliasInputs.length > 5) {
          throw new StoreError("INVALID_INPUT", "单次最多提交 5 条 aliases");
        }
        if (feedbackInputs.length > 5) {
          throw new StoreError("INVALID_INPUT", "单次最多提交 5 条 feedback");
        }

        const verifyOneSignal = (sigId: string, allowedKinds: TurnKind[]): string => {
          const clean = sigId.trim();
          assertValidId(clean, "signal_id");
          if (priorConsumed.has(clean)) {
            throw new StoreError("SIGNAL_REQUIRED", `信号 '${clean}' 已被先前学习请求使用，禁止跨请求重复计权`);
          }
          if (undoneTurnSet.has(clean)) {
            throw new StoreError("SIGNAL_REQUIRED", `信号 '${clean}' 所属记录已被撤销，无法使用`);
          }
          const row = db
            .prepare("SELECT discussion_id, kind, expires_at FROM interaction_logs WHERE interaction_id = ?")
            .get(clean) as { discussion_id: string | null; kind: string; expires_at: string } | undefined;
          if (!row || row.discussion_id !== discussionId || !row.kind.startsWith("turn:")) {
            throw new StoreError("SIGNAL_REQUIRED", `在当前讨论中未找到有效信号 '${clean}'`);
          }
          if (row.expires_at < ts) {
            throw new StoreError("SIGNAL_REQUIRED", `信号 '${clean}' 已过保留期`);
          }
          const turnKind = row.kind.slice(5) as TurnKind;
          if (!allowedKinds.includes(turnKind)) {
            throw new StoreError(
              "SIGNAL_REQUIRED",
              `信号 '${clean}' 类型为 '${turnKind}'，不满足所需的 [${allowedKinds.join(", ")}]`
            );
          }
          return clean;
        };

        const p1Signals = new Set<string>();

        // Validate aliases up front before writing
        const validatedAliases: {
          intent: string;
          term: string;
          termNorm: string;
          expansion: string;
          expansionNorm: string;
          relation: AliasRelation;
        }[] = [];
        const seenAliasKeys = new Set<string>();

        if (aliasInputs.length > 0) {
          // Require at least one explicit user signal in this request when teaching aliases
          if (extraVerifiedSignals.size === 0) {
            const allowedAliasKinds: TurnKind[] = ["confirmation", "constraint", "objection", "practice"];
            const candidate = req.confirmation_id?.trim()
              ? req.confirmation_id.trim()
              : (req.signal_ids || []).find((s) => s.trim())?.trim();
            if (candidate) {
              p1Signals.add(verifyOneSignal(candidate, allowedAliasKinds));
            } else {
              const inTurns = turnRows.filter((t) => allowedAliasKinds.includes(t.kind));
              if (inTurns.length === 1) {
                p1Signals.add(verifyOneSignal(inTurns[0].interaction_id, allowedAliasKinds));
              } else {
                throw new StoreError(
                  "SIGNAL_REQUIRED",
                  "写入词汇映射 (aliases) 需要明确的用户信号（如 confirmation / constraint / objection）"
                );
              }
            }
          }

          for (const a of aliasInputs) {
            const intent = (a.intent || "*").trim().toLowerCase();
            if (!INTENT_RE.test(intent)) {
              throw new StoreError("INVALID_INPUT", `无效的 alias intent '${intent}'（须为 '*' 或小写字母数字短横线）`);
            }
            const term = (a.term || "").trim();
            const expansion = (a.expansion || "").trim();
            if (!term || charLen(term) > 120 || !expansion || charLen(expansion) > 120) {
              throw new StoreError("INVALID_INPUT", "alias 的 term 与 expansion 须为 1-120 字符");
            }
            if (!["synonym", "related", "remedy"].includes(a.relation)) {
              throw new StoreError("INVALID_INPUT", `无效的 alias relation '${String(a.relation)}'`);
            }
            const termNorm = normalizeForDedup(term);
            const expansionNorm = normalizeForDedup(expansion);
            if (termNorm === expansionNorm) {
              throw new StoreError("INVALID_INPUT", `alias term 与 expansion 不能相同 ('${term}')`);
            }
            const dedupKey = `${intent}|${termNorm}|${expansionNorm}|${a.relation}`;
            if (seenAliasKeys.has(dedupKey)) continue;
            seenAliasKeys.add(dedupKey);
            validatedAliases.push({
              intent,
              term,
              termNorm,
              expansion,
              expansionNorm,
              relation: a.relation,
            });
          }
        }

        // Validate feedback up front before writing
        const validatedFeedback: {
          intent: string;
          tweetId: string;
          direction: FeedbackDirection;
          reason: string;
          signalId: string;
        }[] = [];
        const seenFbPairs = new Set<string>();

        for (const fb of feedbackInputs) {
          const intent = (fb.intent || "").trim().toLowerCase();
          if (!intent || intent === "*" || !INTENT_RE.test(intent)) {
            throw new StoreError(
              "INVALID_INPUT",
              `feedback 必须指定具体的非通配符 intent（如 'agent-memory'），收到 '${fb.intent || ""}'`
            );
          }
          const tweetId = (fb.tweet_id || "").trim();
          if (!tweetId || !resolveBookmark(tweetId)) {
            throw new StoreError("SOURCE_NOT_FOUND", `feedback 引用的书签 '${tweetId}' 不存在于书签库`);
          }
          if (!["positive", "negative"].includes(fb.direction)) {
            throw new StoreError("INVALID_INPUT", `无效的 feedback direction '${String(fb.direction)}'`);
          }
          const reason = (fb.reason || "").trim();
          if (!reason || charLen(reason) > 300) {
            throw new StoreError("INVALID_INPUT", "feedback reason 须为 1-300 字符");
          }
          const pairKey = `${intent}|${tweetId}`;
          if (seenFbPairs.has(pairKey)) {
            throw new StoreError("INVALID_INPUT", `同一事件同一意图 '${intent}' 下书签 '${tweetId}' 最多提交一次反馈`);
          }
          seenFbPairs.add(pairKey);

          const allowedKinds: TurnKind[] =
            fb.direction === "positive" ? ["confirmation", "practice"] : ["objection", "rejection"];
          let resolvedSig = fb.signal_id?.trim() || "";
          if (!resolvedSig) {
            const matching = turnRows.filter((t) => allowedKinds.includes(t.kind));
            if (matching.length === 1) {
              resolvedSig = matching[0].interaction_id;
            } else if (req.confirmation_id?.trim() && fb.direction === "positive") {
              resolvedSig = req.confirmation_id.trim();
            }
          }
          if (!resolvedSig) {
            throw new StoreError(
              "SIGNAL_REQUIRED",
              `feedback (${fb.direction}) 需要明确的用户信号 [${allowedKinds.join(" / ")}]（请在 turns 附带或指定 signal_id）`
            );
          }
          const verifiedSig = verifyOneSignal(resolvedSig, allowedKinds);
          p1Signals.add(verifiedSig);
          validatedFeedback.push({
            intent,
            tweetId,
            direction: fb.direction,
            reason,
            signalId: verifiedSig,
          });
        }

        const prepareAliases = (): number => {
          let count = 0;
          for (const a of validatedAliases) {
            const existing = db
              .prepare(
                `SELECT alias_id, head_event_id, deleted_at
                 FROM query_aliases
                 WHERE scope = ? AND intent = ? AND term_norm = ? AND expansion_norm = ? AND relation = ?`
              )
              .get(scope, a.intent, a.termNorm, a.expansionNorm, a.relation) as
              | { alias_id: string; head_event_id: string; deleted_at: string | null }
              | undefined;

            if (existing && existing.deleted_at === null) {
              continue; // Already active in this scope
            }

            if (existing && existing.deleted_at !== null) {
              db.prepare(
                `UPDATE query_aliases
                 SET term = ?, expansion = ?, head_event_id = ?, updated_at = ?, deleted_at = NULL
                 WHERE alias_id = ?`
              ).run(a.term, a.expansion, eventId, ts, existing.alias_id);
              db.prepare(
                `INSERT INTO learning_changes
                 (learning_event_id, object_type, object_id, previous_effective_event_id, before_ref, after_ref, created_at)
                 VALUES (?, 'query_alias', ?, ?, 'deleted', 'active', ?)`
              ).run(eventId, existing.alias_id, existing.head_event_id, ts);
              count++;
            } else {
              const aliasId = genId("al");
              db.prepare(
                `INSERT INTO query_aliases
                 (alias_id, scope, intent, term, term_norm, expansion, expansion_norm, relation, head_event_id, created_at, updated_at, deleted_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`
              ).run(
                aliasId,
                scope,
                a.intent,
                a.term,
                a.termNorm,
                a.expansion,
                a.expansionNorm,
                a.relation,
                eventId,
                ts,
                ts
              );
              db.prepare(
                `INSERT INTO learning_changes
                 (learning_event_id, object_type, object_id, previous_effective_event_id, before_ref, after_ref, created_at)
                 VALUES (?, 'query_alias', ?, NULL, NULL, 'active', ?)`
              ).run(eventId, aliasId, ts);
              count++;
            }
          }
          return count;
        };

        const prepareFeedback = (): number => {
          let count = 0;
          for (const fb of validatedFeedback) {
            const fbId = genId("fb");
            db.prepare(
              `INSERT INTO retrieval_feedback
               (feedback_id, scope, intent, tweet_id, direction, reason, signal_id, learning_event_id, created_at, deleted_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`
            ).run(fbId, scope, fb.intent, fb.tweetId, fb.direction, fb.reason, fb.signalId, eventId, ts);
            db.prepare(
              `INSERT INTO learning_changes
               (learning_event_id, object_type, object_id, previous_effective_event_id, before_ref, after_ref, created_at)
               VALUES (?, 'retrieval_feedback', ?, NULL, NULL, 'active', ?)`
            ).run(eventId, fbId, ts);
            count++;
          }
          return count;
        };

        return {
          prepareAliases,
          prepareFeedback,
          usedSignals: Array.from(p1Signals),
        };
      };

      // === ACTION: RECORD ===
      if (req.action === "record") {
        if (!req.turns || req.turns.length === 0) {
          throw new StoreError("INVALID_INPUT", "action='record' 必须提供 turns");
        }
        const { insertedIds } = insertTurnsInTx(db, discussionId, req.turns, ts);
        const receipt: LearnReceipt = {
          learning_event_id: eventId,
          discussion_id: discussionId,
          knowledge_id: null,
          version: null,
          delta: "no_change",
          replayed: false,
          affected: { entries: 0, sources: 0, turns: insertedIds.length },
        };

        db.prepare(
          `INSERT INTO learning_events
           (learning_event_id, request_id, request_fingerprint, discussion_id, action, delta, receipt_json, turn_ids_json, signal_ids_json, undo_of, created_at)
           VALUES (?, ?, ?, ?, 'record', 'no_change', ?, ?, '[]', NULL, ?)`
        ).run(
          eventId,
          requestId,
          fingerprint,
          discussionId,
          JSON.stringify(receipt),
          JSON.stringify(insertedIds),
          ts
        );

        db.prepare(
          `INSERT INTO learning_changes
           (learning_event_id, object_type, object_id, previous_effective_event_id, before_ref, after_ref, created_at)
           VALUES (?, 'discussion_turns', ?, NULL, NULL, ?, ?)`
        ).run(eventId, discussionId, JSON.stringify(insertedIds), ts);

        bumpReadVersion(db);
        db.exec("COMMIT");
        return receipt;
      }

      // === ACTION: COMMIT (C1: create / extend / supersede) ===
      if (req.action === "commit") {
        const delta = req.delta;
        if (!delta || !["create", "extend", "supersede"].includes(delta)) {
          throw new StoreError("INVALID_INPUT", "C1 阶段 commit 仅支持 delta: create / extend / supersede");
        }
        const reason = (req.reason || "").trim();
        if (!reason || charLen(reason) > 500) {
          throw new StoreError("INVALID_INPUT", "reason 须为 1-500 字符");
        }
        if (!req.entry) {
          throw new StoreError("INVALID_INPUT", `delta='${delta}' 必须提供 entry`);
        }

        const insertedTurns = req.turns?.length
          ? insertTurnsInTx(db, discussionId, req.turns, ts)
          : { insertedIds: [] as string[], allTurnRows: [] as { interaction_id: string; kind: TurnKind }[] };

        // Load existing target entry if extend / supersede
        let prevEntryRow:
          | {
              knowledge_id: string;
              scope: string;
              current_version: number;
              head_event_id: string;
              deleted_at: string | null;
            }
          | undefined;
        let prevSnapshot: StoredEntrySnapshot | undefined;
        let prevSources: ResolvedSource[] | undefined;

        if (delta === "create") {
          if (req.knowledge_id || req.expected_version !== undefined) {
            throw new StoreError("INVALID_INPUT", "delta='create' 不能指定 knowledge_id 或 expected_version");
          }
        } else {
          const targetId = (req.knowledge_id || "").trim();
          if (!targetId || !Number.isInteger(req.expected_version) || (req.expected_version ?? 0) <= 0) {
            throw new StoreError("INVALID_INPUT", `delta='${delta}' 必须提供 knowledge_id 与正整数 expected_version`);
          }
          prevEntryRow = db
            .prepare(
              "SELECT knowledge_id, scope, current_version, head_event_id, deleted_at FROM knowledge_entries WHERE knowledge_id = ?"
            )
            .get(targetId) as typeof prevEntryRow;

          if (!prevEntryRow || prevEntryRow.deleted_at !== null || prevEntryRow.scope !== scope) {
            throw new StoreError("NOT_FOUND", `未在当前 scope '${scope}' 下找到知识条目 '${targetId}'`);
          }
          if (prevEntryRow.current_version !== req.expected_version) {
            throw new StoreError(
              "VERSION_CONFLICT",
              `知识条目 '${targetId}' 当前版本为 v${prevEntryRow.current_version}，与预期版本 v${req.expected_version} 不一致，请先查 history 重新确认`,
              { currentVersion: prevEntryRow.current_version }
            );
          }

          const prevRev = db
            .prepare("SELECT snapshot_json FROM knowledge_revisions WHERE knowledge_id = ? AND version = ?")
            .get(targetId, prevEntryRow.current_version) as { snapshot_json: string } | undefined;
          if (prevRev) {
            prevSnapshot = JSON.parse(prevRev.snapshot_json) as StoredEntrySnapshot;
          }
          const prevSrcRows = db
            .prepare(
              "SELECT kind, tweet_id, author_handle, url, locator, claim, detail FROM knowledge_sources WHERE knowledge_id = ? AND version = ? ORDER BY ordinal ASC"
            )
            .all(targetId, prevEntryRow.current_version) as {
            kind: SourceKind;
            tweet_id: string | null;
            author_handle: string | null;
            url: string | null;
            locator: string | null;
            claim: string;
            detail: string | null;
          }[];
          prevSources = prevSrcRows.map((s) => ({
            kind: s.kind,
            ...(s.tweet_id ? { tweet_id: s.tweet_id } : {}),
            ...(s.author_handle ? { author_handle: s.author_handle } : {}),
            ...(s.url ? { url: s.url } : {}),
            ...(s.locator ? { locator: s.locator } : {}),
            claim: s.claim,
            ...(s.detail ? { detail: s.detail } : {}),
          }));
        }

        const { snapshot, sources } = validateEntryAndResolveSources(req.entry, resolveBookmark, prevSources);

        // P0-3: Never allow an unconfirmed pending draft to overwrite an already-confirmed entry
        if (prevSnapshot && prevSnapshot.acceptance === "confirmed" && snapshot.acceptance === "pending") {
          throw new StoreError(
            "INVALID_INPUT",
            "不能用未确认草案 (pending) 覆盖已确认的现行知识版本；请先取得用户确认，或另建独立草案条目"
          );
        }

        const normalizeList = (arr?: string[]) =>
          (arr || []).map((x) => normalizeForDedup(x));
        const normalizeRejected = (arr?: RejectedOption[]) =>
          (arr || []).map((r) => `${normalizeForDedup(r.option)}=>${normalizeForDedup(r.reason)}`);
        const sameDecisionCore = (a: StoredEntrySnapshot, b: StoredEntrySnapshot): boolean =>
          normalizeForDedup(a.question) === normalizeForDedup(b.question) &&
          normalizeForDedup(a.conclusion) === normalizeForDedup(b.conclusion) &&
          a.acceptance === b.acceptance &&
          normalizeForDedup(a.initial_solution || "") === normalizeForDedup(b.initial_solution || "") &&
          canonicalStringify(normalizeList(a.topics)) === canonicalStringify(normalizeList(b.topics)) &&
          canonicalStringify(normalizeList(a.constraints)) === canonicalStringify(normalizeList(b.constraints)) &&
          canonicalStringify(normalizeList(a.applies_when)) === canonicalStringify(normalizeList(b.applies_when)) &&
          canonicalStringify(normalizeList(a.excludes)) === canonicalStringify(normalizeList(b.excludes)) &&
          canonicalStringify(normalizeRejected(a.rejected_options)) ===
            canonicalStringify(normalizeRejected(b.rejected_options));

        // Signal verification + v0.2 auto-derivation when unambiguous
        const requiredSignalKinds: TurnKind[] = [];
        const coreChanged =
          !prevSnapshot ||
          delta === "supersede" ||
          !sameDecisionCore(prevSnapshot, snapshot);

        const isPracticeOnlyExtend =
          delta === "extend" &&
          Boolean(prevSnapshot) &&
          !coreChanged &&
          prevSnapshot!.practice !== snapshot.practice;

        if (isPracticeOnlyExtend) {
          requiredSignalKinds.push("practice");
        } else if (delta === "supersede") {
          if (snapshot.acceptance === "rejected") {
            requiredSignalKinds.push("rejection");
          } else {
            requiredSignalKinds.push("confirmation");
          }
        } else if (snapshot.acceptance === "confirmed") {
          requiredSignalKinds.push("confirmation");
        } else if (snapshot.acceptance === "rejected") {
          requiredSignalKinds.push("rejection");
        }

        // P0-2: A new or modified/superseded core solution may NEVER inherit 'succeeded'/'failed'
        // practice status from a prior version without fresh practice evidence.
        if (snapshot.practice !== "untested" && !isPracticeOnlyExtend) {
          if (coreChanged || !prevSnapshot || prevSnapshot.practice !== snapshot.practice) {
            requiredSignalKinds.push("practice");
          }
        }

        const candidateSignals = new Set<string>();
        if (req.confirmation_id?.trim()) candidateSignals.add(req.confirmation_id.trim());
        for (const sid of req.signal_ids || []) {
          if (sid.trim()) candidateSignals.add(sid.trim());
        }

        // Auto-derive unambiguous signals from turns submitted in this call (v0.2 ergonomics)
        for (const needKind of requiredSignalKinds) {
          const matchingInTurns = insertedTurns.allTurnRows.filter((t) => t.kind === needKind);
          if (matchingInTurns.length === 1) {
            candidateSignals.add(matchingInTurns[0].interaction_id);
          }
        }

        const consumed = getConsumedSignalIds(db, discussionId);
        const undoneTurns = getUndoneRecordTurnIds(db, discussionId);
        const verifiedKinds = new Set<string>();
        const verifiedSignalIds: string[] = [];

        for (const sigId of candidateSignals) {
          if (consumed.has(sigId)) {
            throw new StoreError("SIGNAL_REQUIRED", `信号 '${sigId}' 已被其他主变更使用，请取得新的用户确认`);
          }
          if (undoneTurns.has(sigId)) {
            throw new StoreError("SIGNAL_REQUIRED", `信号 '${sigId}' 所属记录已被撤销，无法复用`);
          }
          const logRow = db
            .prepare(
              "SELECT discussion_id, kind, expires_at FROM interaction_logs WHERE interaction_id = ?"
            )
            .get(sigId) as { discussion_id: string | null; kind: string; expires_at: string } | undefined;

          if (!logRow || logRow.discussion_id !== discussionId || !logRow.kind.startsWith("turn:")) {
            throw new StoreError("SIGNAL_REQUIRED", `在当前讨论中未找到有效的用户信号 '${sigId}'`);
          }
          if (logRow.expires_at < ts) {
            throw new StoreError("SIGNAL_REQUIRED", `信号 '${sigId}' 已过保留期，请重新取得用户确认`);
          }
          verifiedKinds.add(logRow.kind.slice(5));
          verifiedSignalIds.push(sigId);
        }

        for (const needKind of requiredSignalKinds) {
          if (!verifiedKinds.has(needKind)) {
            throw new StoreError(
              "SIGNAL_REQUIRED",
              `当前变更需要明确的用户 '${needKind}' 信号（请在 turns 中附带或传入 confirmation_id / signal_ids）`
            );
          }
        }

        const p1Plan = applyAuxiliaryP1InTx(
          insertedTurns.allTurnRows,
          new Set(verifiedSignalIds),
          consumed,
          undoneTurns
        );
        for (const s of p1Plan.usedSignals) {
          if (!verifiedSignalIds.includes(s)) verifiedSignalIds.push(s);
        }

        // Duplicate check on create
        if (delta === "create") {
          const normQ = normalizeForDedup(snapshot.question);
          const normC = normalizeForDedup(snapshot.conclusion);
          const existingEntries = db
            .prepare(
              `SELECT e.knowledge_id, r.snapshot_json
               FROM knowledge_entries e
               JOIN knowledge_revisions r ON r.knowledge_id = e.knowledge_id AND r.version = e.current_version
               WHERE e.scope = ? AND e.deleted_at IS NULL`
            )
            .all(scope) as { knowledge_id: string; snapshot_json: string }[];

          for (const row of existingEntries) {
            const snap = JSON.parse(row.snapshot_json) as StoredEntrySnapshot;
            if (normalizeForDedup(snap.question) === normQ && normalizeForDedup(snap.conclusion) === normC) {
              throw new StoreError(
                "DUPLICATE_ENTRY",
                `同范围下已存在相同内容条目 '${row.knowledge_id}'，请改用 extend 修订`,
                { existingId: row.knowledge_id }
              );
            }
          }
        }

        const knowledgeId = delta === "create" ? genId("k") : prevEntryRow!.knowledge_id;
        const newVersion = delta === "create" ? 1 : prevEntryRow!.current_version + 1;
        const prevVersion = delta === "create" ? null : prevEntryRow!.current_version;
        const prevHeadEvent = delta === "create" ? null : prevEntryRow!.head_event_id;

        const receipt: LearnReceipt = {
          learning_event_id: eventId,
          discussion_id: discussionId,
          knowledge_id: knowledgeId,
          version: newVersion,
          delta,
          replayed: false,
          affected: {
            entries: 1,
            sources: sources.length,
            turns: insertedTurns.insertedIds.length,
          },
        };

        db.prepare(
          `INSERT INTO learning_events
           (learning_event_id, request_id, request_fingerprint, discussion_id, action, delta, receipt_json, turn_ids_json, signal_ids_json, undo_of, created_at)
           VALUES (?, ?, ?, ?, 'commit', ?, ?, ?, ?, NULL, ?)`
        ).run(
          eventId,
          requestId,
          fingerprint,
          discussionId,
          delta,
          JSON.stringify(receipt),
          JSON.stringify(insertedTurns.insertedIds),
          JSON.stringify(verifiedSignalIds),
          ts
        );

        if (delta === "create") {
          db.prepare(
            `INSERT INTO knowledge_entries
             (knowledge_id, scope, topics_json, current_version, head_event_id, created_at, updated_at, deleted_at)
             VALUES (?, ?, ?, 1, ?, ?, ?, NULL)`
          ).run(knowledgeId, scope, JSON.stringify(snapshot.topics), eventId, ts, ts);
        } else {
          db.prepare(
            `UPDATE knowledge_entries
             SET current_version = ?, head_event_id = ?, topics_json = ?, updated_at = ?
             WHERE knowledge_id = ?`
          ).run(newVersion, eventId, JSON.stringify(snapshot.topics), ts, knowledgeId);
        }

        db.prepare(
          `INSERT INTO knowledge_revisions
           (knowledge_id, version, learning_event_id, previous_version, snapshot_json, reason, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        ).run(knowledgeId, newVersion, eventId, prevVersion, JSON.stringify(snapshot), reason, ts);

        const insertSrcStmt = db.prepare(
          `INSERT INTO knowledge_sources
           (knowledge_id, version, ordinal, kind, tweet_id, author_handle, url, locator, claim, detail)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        );
        sources.forEach((s, idx) => {
          insertSrcStmt.run(
            knowledgeId,
            newVersion,
            idx + 1,
            s.kind,
            s.tweet_id ?? null,
            s.author_handle ?? null,
            s.url ?? null,
            s.locator ?? null,
            s.claim,
            s.detail ?? null
          );
        });

        db.prepare(
          `INSERT INTO learning_changes
           (learning_event_id, object_type, object_id, previous_effective_event_id, before_ref, after_ref, created_at)
           VALUES (?, 'knowledge_entry', ?, ?, ?, ?, ?)`
        ).run(
          eventId,
          knowledgeId,
          prevHeadEvent,
          prevVersion !== null ? `v${prevVersion}` : null,
          `v${newVersion}`,
          ts
        );

        const appliedAliases = p1Plan.prepareAliases();
        const appliedFeedback = p1Plan.prepareFeedback();
        if (appliedAliases > 0 || appliedFeedback > 0) {
          receipt.affected.aliases = appliedAliases;
          receipt.affected.feedback = appliedFeedback;
          db.prepare("UPDATE learning_events SET receipt_json = ? WHERE learning_event_id = ?").run(
            JSON.stringify(receipt),
            eventId
          );
        }

        bumpReadVersion(db);
        db.exec("COMMIT");
        return receipt;
      }

      // === ACTION: FEEDBACK (standalone P1 aliases & retrieval_feedback without mutating knowledge_entries) ===
      if (req.action === "feedback") {
        if (req.entry || req.delta) {
          throw new StoreError("INVALID_INPUT", "action='feedback' 不接受 entry 或 delta（主增量为 no_change）");
        }
        if ((!req.aliases || req.aliases.length === 0) && (!req.feedback || req.feedback.length === 0)) {
          throw new StoreError("INVALID_INPUT", "action='feedback' 至少需要提供 aliases 或 feedback 之一");
        }

        const insertedTurns = req.turns?.length
          ? insertTurnsInTx(db, discussionId, req.turns, ts)
          : { insertedIds: [] as string[], allTurnRows: [] as { interaction_id: string; kind: TurnKind }[] };

        const consumed = getConsumedSignalIds(db, discussionId);
        const undoneTurns = getUndoneRecordTurnIds(db, discussionId);
        const p1Plan = applyAuxiliaryP1InTx(insertedTurns.allTurnRows, new Set(), consumed, undoneTurns);

        const receipt: LearnReceipt = {
          learning_event_id: eventId,
          discussion_id: discussionId,
          knowledge_id: null,
          version: null,
          delta: "no_change",
          replayed: false,
          affected: {
            entries: 0,
            sources: 0,
            turns: insertedTurns.insertedIds.length,
            aliases: 0,
            feedback: 0,
          },
        };

        db.prepare(
          `INSERT INTO learning_events
           (learning_event_id, request_id, request_fingerprint, discussion_id, action, delta, receipt_json, turn_ids_json, signal_ids_json, undo_of, created_at)
           VALUES (?, ?, ?, ?, 'feedback', 'no_change', ?, ?, ?, NULL, ?)`
        ).run(
          eventId,
          requestId,
          fingerprint,
          discussionId,
          JSON.stringify(receipt),
          JSON.stringify(insertedTurns.insertedIds),
          JSON.stringify(p1Plan.usedSignals),
          ts
        );

        if (insertedTurns.insertedIds.length > 0) {
          db.prepare(
            `INSERT INTO learning_changes
             (learning_event_id, object_type, object_id, previous_effective_event_id, before_ref, after_ref, created_at)
             VALUES (?, 'discussion_turns', ?, NULL, NULL, ?, ?)`
          ).run(eventId, discussionId, JSON.stringify(insertedTurns.insertedIds), ts);
        }

        receipt.affected.aliases = p1Plan.prepareAliases();
        receipt.affected.feedback = p1Plan.prepareFeedback();
        db.prepare("UPDATE learning_events SET receipt_json = ? WHERE learning_event_id = ?").run(
          JSON.stringify(receipt),
          eventId
        );

        bumpReadVersion(db);
        db.exec("COMMIT");
        return receipt;
      }

      // === ACTION: UNDO ===
      if (req.action === "undo") {
        if (req.turns?.length || req.entry || req.aliases?.length || req.feedback?.length) {
          throw new StoreError("INVALID_INPUT", "action='undo' 不接受 turns、entry、aliases 或 feedback");
        }
        const targetEventId = (req.target_event_id || "").trim();
        const reason = (req.reason || "").trim();
        if (!targetEventId || !reason || charLen(reason) > 500) {
          throw new StoreError("INVALID_INPUT", "action='undo' 必须提供 target_event_id 与 1-500 字符 reason");
        }

        const target = db
          .prepare(
            `SELECT e.learning_event_id, e.discussion_id, e.action, e.delta, e.turn_ids_json, e.undo_of, d.scope
             FROM learning_events e
             JOIN discussions d ON d.discussion_id = e.discussion_id
             WHERE e.learning_event_id = ?`
          )
          .get(targetEventId) as
          | {
              learning_event_id: string;
              discussion_id: string;
              action: string;
              delta: string;
              turn_ids_json: string;
              undo_of: string | null;
              scope: string;
            }
          | undefined;

        if (!target || target.scope !== scope) {
          throw new StoreError("NOT_FOUND", `未在当前 scope '${scope}' 下找到学习事件 '${targetEventId}'`);
        }
        if (target.undo_of !== null || target.action === "undo") {
          throw new StoreError("INVALID_INPUT", "补偿撤销事件不能再次被撤销");
        }

        const already = db
          .prepare("SELECT learning_event_id FROM learning_events WHERE undo_of = ?")
          .get(targetEventId) as { learning_event_id: string } | undefined;
        if (already) {
          throw new StoreError("ALREADY_UNDONE", `事件 '${targetEventId}' 已被 '${already.learning_event_id}' 撤销`, {
            conflictingIds: [already.learning_event_id],
          });
        }

        const changes = db
          .prepare(
            `SELECT object_type, object_id, previous_effective_event_id, before_ref, after_ref
             FROM learning_changes WHERE learning_event_id = ?`
          )
          .all(targetEventId) as {
          object_type: string;
          object_id: string;
          previous_effective_event_id: string | null;
          before_ref: string | null;
          after_ref: string;
        }[];

        // Dependency checks before mutating anything
        const conflicts: string[] = [];
        for (const ch of changes) {
          if (ch.object_type === "knowledge_entry") {
            const entry = db
              .prepare("SELECT head_event_id, deleted_at FROM knowledge_entries WHERE knowledge_id = ?")
              .get(ch.object_id) as { head_event_id: string; deleted_at: string | null } | undefined;
            if (!entry || entry.deleted_at !== null || entry.head_event_id !== targetEventId) {
              conflicts.push(entry?.head_event_id || ch.object_id);
            }
          } else if (ch.object_type === "query_alias") {
            const al = db
              .prepare("SELECT head_event_id, deleted_at FROM query_aliases WHERE alias_id = ?")
              .get(ch.object_id) as { head_event_id: string; deleted_at: string | null } | undefined;
            if (!al || al.deleted_at !== null || al.head_event_id !== targetEventId) {
              conflicts.push(al?.head_event_id || ch.object_id);
            }
          } else if (ch.object_type === "discussion_turns") {
            const turnIds = JSON.parse(target.turn_ids_json) as string[];
            if (turnIds.length > 0) {
              const turnSet = new Set(turnIds);
              const depCommits = db
                .prepare(
                  `SELECT e.learning_event_id, e.signal_ids_json
                   FROM learning_events e
                   LEFT JOIN learning_events u ON u.undo_of = e.learning_event_id
                   WHERE e.discussion_id = ? AND e.learning_event_id != ? AND e.action IN ('commit', 'feedback') AND u.learning_event_id IS NULL`
                )
                .all(target.discussion_id, targetEventId) as { learning_event_id: string; signal_ids_json: string }[];
              for (const dc of depCommits) {
                const sigs = JSON.parse(dc.signal_ids_json) as string[];
                if (sigs.some((s) => turnSet.has(s))) {
                  conflicts.push(dc.learning_event_id);
                }
              }
            }
          }
        }

        if (conflicts.length > 0) {
          throw new StoreError(
            "UNDO_CONFLICT",
            `事件 '${targetEventId}' 存在未撤销的后续依赖 (${conflicts.join(", ")})，请先撤销后续事件`,
            { conflictingIds: conflicts }
          );
        }

        let receiptKnowledgeId: string | null = null;
        let receiptVersion: number | null = null;
        let affectedEntries = 0;
        let affectedSources = 0;
        let affectedTurns = 0;
        let affectedAliases = 0;
        let affectedFeedback = 0;

        // First insert compensating event row (receipt finalized & updated right after applying compensation)
        db.prepare(
          `INSERT INTO learning_events
           (learning_event_id, request_id, request_fingerprint, discussion_id, action, delta, receipt_json, turn_ids_json, signal_ids_json, undo_of, created_at)
           VALUES (?, ?, ?, ?, 'undo', ?, '{}', '[]', '[]', ?, ?)`
        ).run(eventId, requestId, fingerprint, discussionId, target.delta, targetEventId, ts);

        for (const ch of changes) {
          if (ch.object_type === "knowledge_entry") {
            affectedEntries++;
            receiptKnowledgeId = ch.object_id;
            const entry = db
              .prepare("SELECT current_version FROM knowledge_entries WHERE knowledge_id = ?")
              .get(ch.object_id) as { current_version: number };

            if (target.delta === "create" || ch.before_ref === null) {
              receiptVersion = entry.current_version;
              db.prepare(
                "UPDATE knowledge_entries SET deleted_at = ?, updated_at = ? WHERE knowledge_id = ?"
              ).run(ts, ts, ch.object_id);
            } else {
              // Restore previous snapshot into a NEW monotonic version (version never goes backward)
              const prevVerNum = Number.parseInt(ch.before_ref.replace(/^v/, ""), 10);
              const prevRev = db
                .prepare("SELECT snapshot_json FROM knowledge_revisions WHERE knowledge_id = ? AND version = ?")
                .get(ch.object_id, prevVerNum) as { snapshot_json: string };
              const prevSnap = JSON.parse(prevRev.snapshot_json) as StoredEntrySnapshot;
              const prevSrcs = db
                .prepare(
                  "SELECT ordinal, kind, tweet_id, author_handle, url, locator, claim, detail FROM knowledge_sources WHERE knowledge_id = ? AND version = ? ORDER BY ordinal ASC"
                )
                .all(ch.object_id, prevVerNum) as {
                ordinal: number;
                kind: string;
                tweet_id: string | null;
                author_handle: string | null;
                url: string | null;
                locator: string | null;
                claim: string;
                detail: string | null;
              }[];

              const newVer = entry.current_version + 1;
              receiptVersion = newVer;
              affectedSources += prevSrcs.length;

              db.prepare(
                `INSERT INTO knowledge_revisions
                 (knowledge_id, version, learning_event_id, previous_version, snapshot_json, reason, created_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?)`
              ).run(ch.object_id, newVer, eventId, entry.current_version, prevRev.snapshot_json, `撤销 ${targetEventId}: ${reason}`, ts);

              const insSrc = db.prepare(
                `INSERT INTO knowledge_sources
                 (knowledge_id, version, ordinal, kind, tweet_id, author_handle, url, locator, claim, detail)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
              );
              for (const s of prevSrcs) {
                insSrc.run(
                  ch.object_id,
                  newVer,
                  s.ordinal,
                  s.kind,
                  s.tweet_id,
                  s.author_handle,
                  s.url,
                  s.locator,
                  s.claim,
                  s.detail
                );
              }

              // Restore head_event_id to previous_effective_event_id so earlier events remain undoable in LIFO order
              db.prepare(
                `UPDATE knowledge_entries
                 SET current_version = ?, head_event_id = ?, topics_json = ?, updated_at = ?
                 WHERE knowledge_id = ?`
              ).run(
                newVer,
                ch.previous_effective_event_id || eventId,
                JSON.stringify(prevSnap.topics || []),
                ts,
                ch.object_id
              );
            }
          } else if (ch.object_type === "discussion_turns") {
            const turnIds = JSON.parse(target.turn_ids_json) as string[];
            affectedTurns += turnIds.length;
          } else if (ch.object_type === "query_alias") {
            affectedAliases++;
            db.prepare(
              `UPDATE query_aliases
               SET deleted_at = ?, head_event_id = ?, updated_at = ?
               WHERE alias_id = ?`
            ).run(ts, ch.previous_effective_event_id || targetEventId, ts, ch.object_id);
          } else if (ch.object_type === "retrieval_feedback") {
            affectedFeedback++;
            db.prepare("UPDATE retrieval_feedback SET deleted_at = ? WHERE feedback_id = ?").run(
              ts,
              ch.object_id
            );
          }
        }

        const receipt: LearnReceipt = {
          learning_event_id: eventId,
          discussion_id: discussionId,
          knowledge_id: receiptKnowledgeId,
          version: receiptVersion,
          delta: target.delta,
          replayed: false,
          undo_of: targetEventId,
          affected: {
            entries: affectedEntries,
            sources: affectedSources,
            turns: affectedTurns,
            ...(affectedAliases > 0 ? { aliases: affectedAliases } : {}),
            ...(affectedFeedback > 0 ? { feedback: affectedFeedback } : {}),
          },
        };

        db.prepare("UPDATE learning_events SET receipt_json = ? WHERE learning_event_id = ?").run(
          JSON.stringify(receipt),
          eventId
        );

        bumpReadVersion(db);
        db.exec("COMMIT");
        return receipt;
      }

      throw new StoreError("INVALID_INPUT", `不支持的 action '${String(req.action)}'`);
    } catch (err) {
      try {
        db.exec("ROLLBACK");
      } catch {
        // ignore
      }
      throw err;
    }
  } catch (err) {
    throw classifySqliteError(err);
  }
}

export interface MemorySearchOptions {
  scope?: string;
  queryTerms: string[];
  phrases: string[];
  excludedTerms: string[];
  matchMode: "bm25" | "all";
  limit: number;
  bookmarkFilter?: (tweetId: string) => boolean;
  bookmarkExcluded?: (tweetId: string) => boolean;
  hasBookmarkFilter: boolean;
  hasBookmarkExclusion?: boolean;
  bookmarkExists: (tweetId: string) => boolean;
}

export function searchPersonalMemory(opts: MemorySearchOptions): MemorySearchResponse {
  if (!isLearningEnabled()) {
    return { status: "disabled", items: [], has_more: false };
  }

  const scope = validateScope(opts.scope);
  if (!isScopeAuthorized(scope)) {
    return { status: "ok", items: [], has_more: false };
  }

  // Per spec: do not dump personal memory when query has no free-text terms or phrases
  if (opts.queryTerms.length === 0 && opts.phrases.length === 0) {
    return { status: "ok", items: [], has_more: false };
  }

  const emptyRes: MemorySearchResponse = { status: "ok", items: [], has_more: false };
  const unavailableRes: MemorySearchResponse = { status: "unavailable", items: [], has_more: false };

  return withExistingKnowledgeDbReadOnly(
    emptyRes,
    (db) => {
      // P0-1: Check authorization independently for EVERY scope queried (never leak global if unauthorized)
      const rawScopes = scope === "global" ? ["global"] : [scope, "global"];
      const scopes = rawScopes.filter((s) => isScopeAuthorized(s));
      if (scopes.length === 0) {
        return emptyRes;
      }
      const placeholders = scopes.map(() => "?").join(",");

      const rows = db
        .prepare(
          `SELECT e.knowledge_id, e.scope, e.topics_json, e.current_version, e.updated_at, r.snapshot_json
           FROM knowledge_entries e
           JOIN knowledge_revisions r ON r.knowledge_id = e.knowledge_id AND r.version = e.current_version
           WHERE e.deleted_at IS NULL AND e.scope IN (${placeholders})`
        )
        .all(...scopes) as {
        knowledge_id: string;
        scope: string;
        topics_json: string;
        current_version: number;
        updated_at: string;
        snapshot_json: string;
      }[];

      const srcStmt = db.prepare(
        "SELECT kind, tweet_id FROM knowledge_sources WHERE knowledge_id = ? AND version = ? ORDER BY ordinal ASC"
      );

      const candidates: MemorySearchHit[] = [];

      for (const row of rows) {
        const snap = JSON.parse(row.snapshot_json) as StoredEntrySnapshot;
        // Pending drafts never enter normal search
        if (snap.acceptance === "pending") continue;

        const topics = snap.topics || (JSON.parse(row.topics_json) as string[]);
        const corpusParts = [
          snap.question,
          snap.conclusion,
          topics.join(" "),
          snap.initial_solution || "",
          snap.user_note || "",
          (snap.constraints || []).join(" "),
          (snap.objections || []).join(" "),
          (snap.applies_when || []).join(" "),
          (snap.rejected_options || []).map((o) => `${o.option} ${o.reason}`).join(" "),
        ];
        const corpus = corpusParts.filter(Boolean).join(" ");
        const corpusLower = corpus.toLowerCase();

        // Strict exclusions
        if (opts.excludedTerms.some((ex) => corpusLower.includes(ex))) continue;
        // Strict quoted phrases
        if (opts.phrases.some((ph) => !corpusLower.includes(ph))) continue;

        // Term matching
        let matchedCount = 0;
        let score = 0;
        const qLower = snap.question.toLowerCase();
        const cLower = snap.conclusion.toLowerCase();
        const tLower = topics.join(" ").toLowerCase();

        for (const term of opts.queryTerms) {
          let hit = false;
          if (qLower.includes(term)) {
            score += 4.5;
            hit = true;
          }
          if (tLower.includes(term)) {
            score += 3.5;
            hit = true;
          }
          if (cLower.includes(term)) {
            score += 3.0;
            hit = true;
          }
          if (!hit && corpusLower.includes(term)) {
            score += 1.8;
            hit = true;
          }
          if (hit) matchedCount++;
        }

        if (opts.queryTerms.length > 0) {
          if (matchedCount === 0) continue;
          if (opts.matchMode === "all" && matchedCount < opts.queryTerms.length) continue;
          score *= 0.4 + 0.6 * (matchedCount / opts.queryTerms.length);
        } else {
          score = 3.0; // matched via quoted phrase only
        }

        const srcRows = srcStmt.all(row.knowledge_id, row.current_version) as {
          kind: string;
          tweet_id: string | null;
        }[];
        const tweetIds = srcRows.filter((s) => s.kind === "bookmark" && s.tweet_id).map((s) => s.tweet_id!);

        // If bookmark-level negative exclusions (-author:/-domain:/-tag:) match any source, exclude entry
        if (opts.hasBookmarkExclusion && opts.bookmarkExcluded && tweetIds.some((tid) => opts.bookmarkExcluded!(tid))) {
          continue;
        }

        // If bookmark-level positive filters (author/date/type) are active, require >=1 matching bookmark source
        if (opts.hasBookmarkFilter) {
          if (!opts.bookmarkFilter || !tweetIds.some((tid) => opts.bookmarkFilter!(tid))) {
            continue;
          }
        }

        const warnings: string[] = [];
        let allBookmarksUnavailable = tweetIds.length > 0;
        for (const tid of tweetIds) {
          if (opts.bookmarkExists(tid)) {
            allBookmarksUnavailable = false;
          } else {
            warnings.push(`原推 ${tid} 当前不可用`);
          }
        }
        if (snap.practice === "untested") warnings.push("尚未实测");
        if (snap.practice === "failed") warnings.push(`实践失败: ${snap.practice_note || "见历史记录"}`);
        if (snap.acceptance === "rejected") warnings.push("该方案曾被否定，仅作避坑提示");
        if (snap.applies_when?.length) warnings.push(`适用前提: ${snap.applies_when.join("；")}`);
        if (tweetIds.length === 0) warnings.push("个人陈述（无原推来源）");

        const soleSourceUnavailable =
          tweetIds.length > 0 && allBookmarksUnavailable && srcRows.length === tweetIds.length;
        if (soleSourceUnavailable) warnings.push("唯一引用来源已缺失");

        const role: "decision" | "caution" =
          snap.acceptance === "rejected" || snap.practice === "failed" || soleSourceUnavailable
            ? "caution"
            : "decision";

        const rawSnippet =
          role === "caution"
            ? `${snap.question} → ${snap.conclusion}`
            : snap.conclusion;
        const snippet =
          Array.from(rawSnippet).length > 240
            ? `${Array.from(rawSnippet).slice(0, 239).join("")}…`
            : rawSnippet;

        candidates.push({
          knowledge_id: row.knowledge_id,
          version: row.current_version,
          scope: row.scope,
          topics,
          question: snap.question,
          snippet,
          role,
          acceptance: snap.acceptance,
          evidence: snap.evidence,
          practice: snap.practice,
          warnings,
          source_tweet_ids: tweetIds.slice(0, 3),
          updated_at: row.updated_at,
          score: Math.round(score * 100) / 100,
        });
      }

      // Exact scope first, then relevance desc, updated_at desc, knowledge_id asc
      candidates.sort((a, b) => {
        const aExact = a.scope === scope ? 1 : 0;
        const bExact = b.scope === scope ? 1 : 0;
        if (bExact !== aExact) return bExact - aExact;
        if (b.score !== a.score) return b.score - a.score;
        if (b.updated_at !== a.updated_at) return b.updated_at.localeCompare(a.updated_at);
        return a.knowledge_id.localeCompare(b.knowledge_id);
      });

      const clampedLimit = Math.min(5, Math.max(1, opts.limit));
      const items = candidates.slice(0, clampedLimit);
      return {
        status: "ok",
        items,
        has_more: candidates.length > clampedLimit,
      };
    },
    unavailableRes
  );
}

export function queryHistory(
  params: HistoryQueryParams,
  bookmarkExists: (tweetId: string) => boolean
) {
  if (!isLearningEnabled()) {
    throw new StoreError("DISABLED", "本地学习模式未启用（需设置 X_LEARNING_MODE=1）");
  }

  const scope = validateScope(params.scope);
  if (!isScopeAuthorized(scope)) {
    throw new StoreError("NOT_FOUND", `未找到范围 '${scope}' 下的历史记录`);
  }

  const selectors = [
    params.knowledge_id,
    params.discussion_id,
    params.learning_event_id,
    params.tweet_id,
    params.query,
  ].filter((v) => v !== undefined && v.trim() !== "");

  if (selectors.length !== 1) {
    throw new StoreError(
      "INVALID_INPUT",
      "必须且只能指定以下五个选择器之一：knowledge_id / discussion_id / learning_event_id / tweet_id / query"
    );
  }
  if (params.version !== undefined && !params.knowledge_id) {
    throw new StoreError("INVALID_INPUT", "version 参数仅可配合 knowledge_id 使用");
  }

  const detail = params.detail === "full" ? "full" : "summary";
  const maxLimit = params.discussion_id && detail === "full" ? 10 : 30;
  const limit = Math.min(maxLimit, Math.max(1, params.limit ?? 10));
  const offset = Math.max(0, params.offset ?? 0);

  const db = openKnowledgeDb();

  // Helper to hydrate sources with availability marker
  const loadSources = (knowledgeId: string, version: number) => {
    const rows = db
      .prepare(
        "SELECT ordinal, kind, tweet_id, author_handle, url, locator, claim, detail FROM knowledge_sources WHERE knowledge_id = ? AND version = ? ORDER BY ordinal ASC"
      )
      .all(knowledgeId, version) as {
      ordinal: number;
      kind: string;
      tweet_id: string | null;
      author_handle: string | null;
      url: string | null;
      locator: string | null;
      claim: string;
      detail: string | null;
    }[];
    return rows.map((s) => ({
      ordinal: s.ordinal,
      kind: s.kind,
      ...(s.tweet_id ? { tweet_id: s.tweet_id, available: bookmarkExists(s.tweet_id) } : {}),
      ...(s.author_handle ? { author_handle: s.author_handle } : {}),
      ...(s.url ? { url: s.url } : {}),
      ...(s.locator ? { locator: s.locator } : {}),
      claim: s.claim,
      ...(s.detail ? { detail: s.detail } : {}),
    }));
  };

  // 1. Selector: knowledge_id
  if (params.knowledge_id) {
    const kid = params.knowledge_id.trim();
    const entry = db
      .prepare(
        "SELECT knowledge_id, scope, current_version, head_event_id, deleted_at FROM knowledge_entries WHERE knowledge_id = ?"
      )
      .get(kid) as
      | {
          knowledge_id: string;
          scope: string;
          current_version: number;
          head_event_id: string;
          deleted_at: string | null;
        }
      | undefined;

    if (!entry || entry.scope !== scope) {
      throw new StoreError("NOT_FOUND", `未找到知识条目 '${kid}'`);
    }

    const revs = params.version
      ? (db
          .prepare(
            `SELECT r.knowledge_id, r.version, r.learning_event_id, r.previous_version, r.snapshot_json, r.reason, r.created_at, e.delta, e.undo_of
             FROM knowledge_revisions r
             JOIN learning_events e ON e.learning_event_id = r.learning_event_id
             WHERE r.knowledge_id = ? AND r.version = ?`
          )
          .all(kid, params.version) as {
          knowledge_id: string;
          version: number;
          learning_event_id: string;
          previous_version: number | null;
          snapshot_json: string;
          reason: string;
          created_at: string;
          delta: string;
          undo_of: string | null;
        }[])
      : (db
          .prepare(
            `SELECT r.knowledge_id, r.version, r.learning_event_id, r.previous_version, r.snapshot_json, r.reason, r.created_at, e.delta, e.undo_of
             FROM knowledge_revisions r
             JOIN learning_events e ON e.learning_event_id = r.learning_event_id
             WHERE r.knowledge_id = ?
             ORDER BY r.version DESC`
          )
          .all(kid) as {
          knowledge_id: string;
          version: number;
          learning_event_id: string;
          previous_version: number | null;
          snapshot_json: string;
          reason: string;
          created_at: string;
          delta: string;
          undo_of: string | null;
        }[]);

    if (params.version && revs.length === 0) {
      throw new StoreError("NOT_FOUND", `未找到知识条目 '${kid}' 的版本 v${params.version}`);
    }

    const page = revs.slice(offset, offset + limit);
    const items = page.map((r) => {
      const snap = JSON.parse(r.snapshot_json) as StoredEntrySnapshot;
      const state =
        entry.deleted_at !== null
          ? "withdrawn"
          : r.version === entry.current_version
            ? "current"
            : "superseded";
      const base = {
        kind: "revision",
        knowledge_id: r.knowledge_id,
        version: r.version,
        learning_event_id: r.learning_event_id,
        previous_version: r.previous_version,
        state,
        delta: r.delta,
        ...(r.undo_of ? { undo_of: r.undo_of } : {}),
        created_at: r.created_at,
        summary: `${snap.question} → ${Array.from(snap.conclusion).slice(0, 160).join("")}`,
      };
      if (detail === "full") {
        return {
          ...base,
          reason: r.reason,
          entry: snap,
          sources: loadSources(r.knowledge_id, r.version),
        };
      }
      return base;
    });

    const hasMore = offset + items.length < revs.length;
    return {
      items,
      count: items.length,
      offset,
      has_more: hasMore,
      ...(hasMore ? { next_offset: offset + items.length } : {}),
    };
  }

  // 2. Selector: learning_event_id
  if (params.learning_event_id) {
    const eid = params.learning_event_id.trim();
    const ev = db
      .prepare(
        `SELECT e.*, d.scope
         FROM learning_events e
         JOIN discussions d ON d.discussion_id = e.discussion_id
         WHERE e.learning_event_id = ?`
      )
      .get(eid) as
      | {
          learning_event_id: string;
          discussion_id: string;
          action: string;
          delta: string;
          receipt_json: string;
          turn_ids_json: string;
          signal_ids_json: string;
          undo_of: string | null;
          created_at: string;
          scope: string;
        }
      | undefined;

    if (!ev || ev.scope !== scope) {
      throw new StoreError("NOT_FOUND", `未找到学习事件 '${eid}'`);
    }

    const undoneBy = db
      .prepare("SELECT learning_event_id FROM learning_events WHERE undo_of = ?")
      .get(eid) as { learning_event_id: string } | undefined;

    const receipt = JSON.parse(ev.receipt_json) as LearnReceipt;
    const item = {
      kind: "learning_event",
      learning_event_id: ev.learning_event_id,
      discussion_id: ev.discussion_id,
      knowledge_id: receipt.knowledge_id,
      version: receipt.version,
      action: ev.action,
      delta: ev.delta,
      state: undoneBy ? "withdrawn" : ev.undo_of ? "compensating" : "effective",
      ...(ev.undo_of ? { undo_of: ev.undo_of } : {}),
      ...(undoneBy ? { undone_by: undoneBy.learning_event_id } : {}),
      created_at: ev.created_at,
      summary: `${ev.action}/${ev.delta}${receipt.knowledge_id ? ` ${receipt.knowledge_id} v${receipt.version}` : ""}`,
      ...(detail === "full"
        ? {
            turn_ids: JSON.parse(ev.turn_ids_json) as string[],
            signal_ids: JSON.parse(ev.signal_ids_json) as string[],
            affected: receipt.affected,
          }
        : {}),
    };

    return { items: [item], count: 1, offset: 0, has_more: false };
  }

  // 3. Selector: discussion_id
  if (params.discussion_id) {
    const did = params.discussion_id.trim();
    const disc = db
      .prepare("SELECT discussion_id, session_id, scope, coverage, created_at FROM discussions WHERE discussion_id = ?")
      .get(did) as
      | { discussion_id: string; session_id: string; scope: string; coverage: string; created_at: string }
      | undefined;

    if (!disc || disc.scope !== scope) {
      throw new StoreError("NOT_FOUND", `未找到讨论 '${did}'`);
    }

    const now = nowIso();
    // Enforce retention expiry: never return expired trace details; purge expired rows lazily
    const expiredCountRow = db
      .prepare("SELECT COUNT(*) AS c FROM interaction_logs WHERE discussion_id = ? AND expires_at < ?")
      .get(did, now) as { c: number };
    const hadExpiredRows = expiredCountRow.c > 0;
    if (hadExpiredRows) {
      db.prepare("DELETE FROM interaction_logs WHERE discussion_id = ? AND expires_at < ?").run(did, now);
    }

    const logs = db
      .prepare(
        "SELECT interaction_id, sequence, kind, payload_json, created_at, expires_at FROM interaction_logs WHERE discussion_id = ? AND expires_at >= ? ORDER BY sequence ASC, created_at ASC"
      )
      .all(did, now) as {
      interaction_id: string;
      sequence: number | null;
      kind: string;
      payload_json: string;
      created_at: string;
      expires_at: string;
    }[];

    const events = db
      .prepare(
        "SELECT learning_event_id, action, delta, receipt_json, turn_ids_json, undo_of, created_at FROM learning_events WHERE discussion_id = ? ORDER BY created_at ASC"
      )
      .all(did) as {
      learning_event_id: string;
      action: string;
      delta: string;
      receipt_json: string;
      turn_ids_json: string;
      undo_of: string | null;
      created_at: string;
    }[];

    const activeLogIds = new Set(logs.map((l) => l.interaction_id));
    let missingEventTurns = false;
    for (const ev of events) {
      try {
        const tids = JSON.parse(ev.turn_ids_json) as string[];
        if (tids.some((id) => !activeLogIds.has(id))) {
          missingEventTurns = true;
          break;
        }
      } catch {
        // ignore
      }
    }
    const detailsExpired = hadExpiredRows || missingEventTurns;

    const timeline = [
      ...logs.map((l) => {
        const payload = JSON.parse(l.payload_json) as Record<string, unknown>;
        const textSummary =
          typeof payload.summary === "string"
            ? payload.summary
            : `${l.kind}${payload.query ? `: ${String(payload.query)}` : ""} (${String(payload.status || "ok")})`;
        return {
          kind: l.kind,
          interaction_id: l.interaction_id,
          sequence: l.sequence,
          discussion_id: did,
          created_at: l.created_at,
          summary: Array.from(textSummary).slice(0, 240).join(""),
          ...(detail === "full" ? { payload } : {}),
        };
      }),
      ...events.map((e) => {
        const receipt = JSON.parse(e.receipt_json) as LearnReceipt;
        return {
          kind: "learning_event",
          learning_event_id: e.learning_event_id,
          discussion_id: did,
          knowledge_id: receipt.knowledge_id,
          version: receipt.version,
          delta: e.delta,
          ...(e.undo_of ? { undo_of: e.undo_of } : {}),
          created_at: e.created_at,
          summary: `${e.action}/${e.delta}${receipt.knowledge_id ? ` → ${receipt.knowledge_id} v${receipt.version}` : ""}`,
        };
      }),
    ];

    const page = timeline.slice(offset, offset + limit);
    const hasMore = offset + page.length < timeline.length;
    return {
      discussion: {
        discussion_id: disc.discussion_id,
        scope: disc.scope,
        coverage: disc.coverage,
        details_expired: detailsExpired,
      },
      items: page,
      count: page.length,
      offset,
      has_more: hasMore,
      ...(hasMore ? { next_offset: offset + page.length } : {}),
    };
  }

  // 4. Selector: tweet_id
  if (params.tweet_id) {
    const tid = params.tweet_id.trim();
    const rows = db
      .prepare(
        `SELECT DISTINCT e.knowledge_id, e.current_version, e.deleted_at, e.updated_at, r.snapshot_json
         FROM knowledge_sources s
         JOIN knowledge_entries e ON e.knowledge_id = s.knowledge_id
         JOIN knowledge_revisions r ON r.knowledge_id = e.knowledge_id AND r.version = e.current_version
         WHERE s.tweet_id = ? AND e.scope = ?
         ORDER BY e.updated_at DESC, e.knowledge_id ASC`
      )
      .all(tid, scope) as {
      knowledge_id: string;
      current_version: number;
      deleted_at: string | null;
      updated_at: string;
      snapshot_json: string;
    }[];

    const page = rows.slice(offset, offset + limit);
    const items = page.map((r) => {
      const snap = JSON.parse(r.snapshot_json) as StoredEntrySnapshot;
      return {
        kind: "knowledge_entry",
        knowledge_id: r.knowledge_id,
        version: r.current_version,
        state: r.deleted_at ? "withdrawn" : "current",
        created_at: r.updated_at,
        summary: `${snap.question} → ${Array.from(snap.conclusion).slice(0, 180).join("")}`,
      };
    });
    const hasMore = offset + items.length < rows.length;
    return {
      items,
      count: items.length,
      offset,
      has_more: hasMore,
      ...(hasMore ? { next_offset: offset + items.length } : {}),
    };
  }

  // 5. Selector: query (matches question, conclusion, topics)
  const q = (params.query || "").trim().toLowerCase();
  if (!q || charLen(q) > 200) {
    throw new StoreError("INVALID_INPUT", "query 须为 1-200 字符");
  }
  const tokens = q.split(/\s+/).filter(Boolean);
  const rows = db
    .prepare(
      `SELECT e.knowledge_id, e.current_version, e.deleted_at, e.updated_at, r.snapshot_json
       FROM knowledge_entries e
       JOIN knowledge_revisions r ON r.knowledge_id = e.knowledge_id AND r.version = e.current_version
       WHERE e.scope = ?
       ORDER BY e.updated_at DESC, e.knowledge_id ASC`
    )
    .all(scope) as {
    knowledge_id: string;
    current_version: number;
    deleted_at: string | null;
    updated_at: string;
    snapshot_json: string;
  }[];

  const matched = rows.filter((r) => {
    const snap = JSON.parse(r.snapshot_json) as StoredEntrySnapshot;
    const text = `${snap.question} ${snap.conclusion} ${(snap.topics || []).join(" ")}`.toLowerCase();
    return tokens.some((t) => text.includes(t));
  });

  const page = matched.slice(offset, offset + limit);
  const items = page.map((r) => {
    const snap = JSON.parse(r.snapshot_json) as StoredEntrySnapshot;
    return {
      kind: "knowledge_entry",
      knowledge_id: r.knowledge_id,
      version: r.current_version,
      state: r.deleted_at ? "withdrawn" : "current",
      acceptance: snap.acceptance,
      practice: snap.practice,
      created_at: r.updated_at,
      summary: `${snap.question} → ${Array.from(snap.conclusion).slice(0, 180).join("")}`,
    };
  });
  const hasMore = offset + items.length < matched.length;
  return {
    items,
    count: items.length,
    offset,
    has_more: hasMore,
    ...(hasMore ? { next_offset: offset + items.length } : {}),
  };
}

export function getLearningStats() {
  if (!isLearningEnabled()) return null;
  const zeroStats = {
    activeEntries: 0,
    totalEvents: 0,
    undoneEvents: 0,
    traces: 0,
    activeAliases: 0,
    activeFeedback: 0,
  };
  return withExistingKnowledgeDbReadOnly(
    zeroStats,
    (db) => {
      const activeEntries = (
        db.prepare("SELECT COUNT(*) AS c FROM knowledge_entries WHERE deleted_at IS NULL").get() as {
          c: number;
        }
      ).c;
      const totalEvents = (
        db.prepare("SELECT COUNT(*) AS c FROM learning_events").get() as { c: number }
      ).c;
      const undoneEvents = (
        db.prepare("SELECT COUNT(*) AS c FROM learning_events WHERE undo_of IS NOT NULL").get() as {
          c: number;
        }
      ).c;
      const traces = (
        db.prepare("SELECT COUNT(*) AS c FROM interaction_logs").get() as { c: number }
      ).c;
      const activeAliases = (
        db.prepare("SELECT COUNT(*) AS c FROM query_aliases WHERE deleted_at IS NULL").get() as {
          c: number;
        }
      ).c;
      const activeFeedback = (
        db.prepare("SELECT COUNT(*) AS c FROM retrieval_feedback WHERE deleted_at IS NULL").get() as {
          c: number;
        }
      ).c;
      return { activeEntries, totalEvents, undoneEvents, traces, activeAliases, activeFeedback };
    },
    null
  );
}

// ============================================================================
// Direction B: P1 Query Aliases & Retrieval Feedback Resolution (002 FR-011)
// ============================================================================

export interface PersonalizationOptions {
  scope?: string;
  intent?: string;
  freeText: string;
  queryTerms: string[];
  enableAliases?: boolean;
  enableFeedback?: boolean;
  feedbackCap?: number;
}

export interface MatchedAliasItem {
  term: string;
  expansion: string;
  relation: AliasRelation;
  scope: string;
  intent: string;
}

export interface FeedbackAdjustment {
  multiplier: number;
  net: number;
  positive: number;
  negative: number;
  reasons: string[];
}

export interface ResolvedPersonalization {
  applied: boolean;
  scope: string;
  intent: string | null;
  aliasesEnabled: boolean;
  feedbackEnabled: boolean;
  feedbackCap: number;
  expandedPhrases: string[];
  matchedAliases: MatchedAliasItem[];
  hints: { term: string; expansion: string; relation: "related" | "remedy" }[];
  feedbackByTweet: Map<string, FeedbackAdjustment>;
}

export function isAliasesFeatureEnabled(): boolean {
  const raw = (process.env.X_ENABLE_ALIASES || "1").trim().toLowerCase();
  return raw !== "0" && raw !== "false" && raw !== "off";
}

export function isFeedbackFeatureEnabled(): boolean {
  const raw = (process.env.X_ENABLE_FEEDBACK || "1").trim().toLowerCase();
  return raw !== "0" && raw !== "false" && raw !== "off";
}

export function getConfiguredFeedbackCap(): number {
  const raw = (process.env.X_FEEDBACK_CAP || "0.05").trim();
  const parsed = Number.parseFloat(raw);
  if (!Number.isFinite(parsed) || parsed < 0) return 0;
  return Math.min(0.20, parsed);
}

const CJK_SCRIPT_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function matchesAliasTerm(termNorm: string, freeNorm: string, termSet: Set<string>): boolean {
  if (!termNorm) return false;
  if (termSet.has(termNorm)) return true;
  if (!freeNorm) return false;
  if (CJK_SCRIPT_RE.test(termNorm)) {
    return termNorm.length >= 2 && freeNorm.includes(termNorm);
  }
  // Enforce non-alphanumeric word boundaries for ASCII/Latin aliases (prevents e.g. "rag" matching "storage")
  const boundaryRe = new RegExp(`(?:^|[^a-z0-9])${escapeRegExp(termNorm)}(?:[^a-z0-9]|$)`);
  return boundaryRe.test(freeNorm);
}

export function resolveQueryPersonalization(opts: PersonalizationOptions): ResolvedPersonalization {
  const scope = validateScope(opts.scope);
  const intentNorm = opts.intent ? opts.intent.trim().toLowerCase() : null;
  const aliasesEnabled = (opts.enableAliases ?? isAliasesFeatureEnabled()) && isLearningEnabled();
  const feedbackCap = Math.max(0, Math.min(0.20, opts.feedbackCap ?? getConfiguredFeedbackCap()));
  const feedbackEnabled =
    (opts.enableFeedback ?? isFeedbackFeatureEnabled()) &&
    isLearningEnabled() &&
    feedbackCap > 0 &&
    Boolean(intentNorm && intentNorm !== "*");

  const empty: ResolvedPersonalization = {
    applied: false,
    scope,
    intent: intentNorm,
    aliasesEnabled,
    feedbackEnabled,
    feedbackCap,
    expandedPhrases: [],
    matchedAliases: [],
    hints: [],
    feedbackByTweet: new Map(),
  };

  if (!isLearningEnabled() || !isScopeAuthorized(scope)) {
    return empty;
  }
  if (!aliasesEnabled && !feedbackEnabled) {
    return empty;
  }

  return withExistingKnowledgeDbReadOnly(empty, (db) => {
    const rawScopes = scope === "global" ? ["global"] : [scope, "global"];
    const scopes = rawScopes.filter((s) => isScopeAuthorized(s));
    if (scopes.length === 0) return empty;
    const scopePlaceholders = scopes.map(() => "?").join(",");

    const expandedPhrases: string[] = [];
    const matchedAliases: MatchedAliasItem[] = [];
    const hints: { term: string; expansion: string; relation: "related" | "remedy" }[] = [];

    if (aliasesEnabled && (opts.freeText.trim().length > 0 || opts.queryTerms.length > 0)) {
      const freeNorm = normalizeForDedup(opts.freeText);
      const termSet = new Set(opts.queryTerms.map((t) => normalizeForDedup(t)).filter(Boolean));

      const intents = intentNorm && intentNorm !== "*" ? [intentNorm, "*"] : ["*"];
      const intentPlaceholders = intents.map(() => "?").join(",");

      const aliasRows = db
        .prepare(
          `SELECT scope, intent, term, term_norm, expansion, expansion_norm, relation
           FROM query_aliases
           WHERE deleted_at IS NULL
             AND scope IN (${scopePlaceholders})
             AND intent IN (${intentPlaceholders})
           ORDER BY updated_at DESC, alias_id ASC`
        )
        .all(...scopes, ...intents) as {
        scope: string;
        intent: string;
        term: string;
        term_norm: string;
        expansion: string;
        expansion_norm: string;
        relation: AliasRelation;
      }[];

      // Sort exact scope & exact intent first
      aliasRows.sort((a, b) => {
        const aS = a.scope === scope ? 1 : 0;
        const bS = b.scope === scope ? 1 : 0;
        if (bS !== aS) return bS - aS;
        const aI = intentNorm && a.intent === intentNorm ? 1 : 0;
        const bI = intentNorm && b.intent === intentNorm ? 1 : 0;
        return bI - aI;
      });

      const seenExpansionNorm = new Set<string>();
      const seenHintKey = new Set<string>();

      for (const row of aliasRows) {
        // 1-hop literal/token match against the user's ORIGINAL query only (never recursive!)
        if (!matchesAliasTerm(row.term_norm, freeNorm, termSet)) continue;

        if (row.relation === "synonym") {
          if (expandedPhrases.length >= 3) continue; // Cap: max 3 synonym expansions
          if (seenExpansionNorm.has(row.expansion_norm) || termSet.has(row.expansion_norm)) continue;
          seenExpansionNorm.add(row.expansion_norm);
          expandedPhrases.push(row.expansion);
          matchedAliases.push({
            term: row.term,
            expansion: row.expansion,
            relation: row.relation,
            scope: row.scope,
            intent: row.intent,
          });
        } else {
          const hk = `${row.relation}|${row.term_norm}|${row.expansion_norm}`;
          if (seenHintKey.has(hk)) continue;
          seenHintKey.add(hk);
          hints.push({
            term: row.term,
            expansion: row.expansion,
            relation: row.relation,
          });
          matchedAliases.push({
            term: row.term,
            expansion: row.expansion,
            relation: row.relation,
            scope: row.scope,
            intent: row.intent,
          });
        }
      }
    }

    // Strict (scope, intent) isolation for retrieval_feedback: NEVER inherit global feedback into project:*
    const feedbackByTweet = new Map<string, FeedbackAdjustment>();
    if (feedbackEnabled && intentNorm && intentNorm !== "*") {
      const fbRows = db
        .prepare(
          `SELECT tweet_id, direction, reason
           FROM retrieval_feedback
           WHERE deleted_at IS NULL
             AND scope = ?
             AND intent = ?
           ORDER BY created_at ASC`
        )
        .all(scope, intentNorm) as {
        tweet_id: string;
        direction: FeedbackDirection;
        reason: string;
      }[];

      const agg = new Map<string, { pos: number; neg: number; reasons: string[] }>();
      for (const r of fbRows) {
        const cur = agg.get(r.tweet_id) || { pos: 0, neg: 0, reasons: [] };
        if (r.direction === "positive") cur.pos++;
        else cur.neg++;
        if (cur.reasons.length < 3 && !cur.reasons.includes(r.reason)) {
          cur.reasons.push(r.reason);
        }
        agg.set(r.tweet_id, cur);
      }

      for (const [tid, counts] of agg.entries()) {
        const net = counts.pos - counts.neg;
        if (net === 0) continue;
        // Bounded adjustment: 1 vote -> ±0.5 * cap, >=2 net votes -> ±cap
        const deltaFrac = Math.max(-feedbackCap, Math.min(feedbackCap, net * (feedbackCap / 2)));
        feedbackByTweet.set(tid, {
          multiplier: 1 + deltaFrac,
          net,
          positive: counts.pos,
          negative: counts.neg,
          reasons: counts.reasons,
        });
      }
    }

    return {
      applied: expandedPhrases.length > 0 || hints.length > 0 || feedbackByTweet.size > 0,
      scope,
      intent: intentNorm,
      aliasesEnabled,
      feedbackEnabled,
      feedbackCap,
      expandedPhrases,
      matchedAliases,
      hints,
      feedbackByTweet,
    };
  });
}

// ============================================================================
// Direction B: Webpage Archives & Vector Chunks Storage (001 Phase 3)
// ============================================================================

export interface WebpageArchiveRow {
  url_hash: string;
  url: string;
  title: string;
  site_name: string;
  status: "ok" | "failed" | "blocked";
  content_chars: number;
  error_message: string | null;
  fetched_at: string;
}

export function getWebpageArchiveRecord(urlHash: string): WebpageArchiveRow | null {
  return withExistingKnowledgeDbReadOnly<WebpageArchiveRow | null>(null, (db) => {
    const row = db
      .prepare("SELECT * FROM webpage_archives WHERE url_hash = ?")
      .get(urlHash) as WebpageArchiveRow | undefined;
    return row || null;
  });
}

export function upsertWebpageArchiveRecord(record: WebpageArchiveRow): void {
  const db = openKnowledgeDb();
  db.prepare(
    `INSERT INTO webpage_archives (url_hash, url, title, site_name, status, content_chars, error_message, fetched_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(url_hash) DO UPDATE SET
       url = excluded.url,
       title = excluded.title,
       site_name = excluded.site_name,
       status = excluded.status,
       content_chars = excluded.content_chars,
       error_message = excluded.error_message,
       fetched_at = excluded.fetched_at`
  ).run(
    record.url_hash,
    record.url,
    record.title,
    record.site_name,
    record.status,
    record.content_chars,
    record.error_message,
    record.fetched_at
  );
}

export function getWebpageArchiveStats(): { ok: number; failed: number; blocked: number } {
  return withExistingKnowledgeDbReadOnly({ ok: 0, failed: 0, blocked: 0 }, (db) => {
    const rows = db
      .prepare("SELECT status, COUNT(*) AS c FROM webpage_archives GROUP BY status")
      .all() as { status: string; c: number }[];
    const out = { ok: 0, failed: 0, blocked: 0 };
    for (const r of rows) {
      if (r.status === "ok") out.ok = r.c;
      else if (r.status === "blocked") out.blocked = r.c;
      else out.failed += r.c;
    }
    return out;
  });
}

export type StoredChunkHashRow = {
  chunk_id: string;
  content_hash: string;
  has_model_vector: number;
};

export function getStoredChunkHashesForTweet(tweetId: string, model: string): Map<string, StoredChunkHashRow> {
  const db = openKnowledgeDb();
  const rows = db
    .prepare(
      `SELECT c.chunk_id, c.content_hash,
              CASE WHEN e.chunk_id IS NOT NULL AND e.model = ? THEN 1 ELSE 0 END AS has_model_vector
       FROM knowledge_chunks c
       LEFT JOIN chunk_embeddings e ON e.chunk_id = c.chunk_id
       WHERE c.tweet_id = ?`
    )
    .all(model, tweetId) as StoredChunkHashRow[];
  const map = new Map<string, StoredChunkHashRow>();
  for (const r of rows) map.set(r.chunk_id, r);
  return map;
}

export interface ChunkUpsertItem {
  chunk_id: string;
  source_kind: string;
  chunk_index: number;
  content_hash: string;
  text_excerpt: string;
  vector?: Float32Array;
}

export function upsertTweetChunksAndEmbeddings(
  tweetId: string,
  model: string,
  dims: number,
  chunks: ChunkUpsertItem[]
): void {
  const db = openKnowledgeDb();
  const ts = nowIso();
  db.exec("BEGIN IMMEDIATE");
  try {
    const keepIds = new Set(chunks.map((c) => c.chunk_id));
    const existing = db
      .prepare("SELECT chunk_id FROM knowledge_chunks WHERE tweet_id = ?")
      .all(tweetId) as { chunk_id: string }[];
    const delStmt = db.prepare("DELETE FROM knowledge_chunks WHERE chunk_id = ?");
    for (const row of existing) {
      if (!keepIds.has(row.chunk_id)) {
        delStmt.run(row.chunk_id);
      }
    }

    const upsertChunkStmt = db.prepare(
      `INSERT INTO knowledge_chunks (chunk_id, tweet_id, source_kind, chunk_index, content_hash, text_excerpt, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(chunk_id) DO UPDATE SET
         source_kind = excluded.source_kind,
         chunk_index = excluded.chunk_index,
         content_hash = excluded.content_hash,
         text_excerpt = excluded.text_excerpt,
         updated_at = excluded.updated_at`
    );
    const upsertVecStmt = db.prepare(
      `INSERT INTO chunk_embeddings (chunk_id, model, dims, vector, created_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(chunk_id) DO UPDATE SET
         model = excluded.model,
         dims = excluded.dims,
         vector = excluded.vector,
         created_at = excluded.created_at`
    );

    for (const c of chunks) {
      upsertChunkStmt.run(c.chunk_id, tweetId, c.source_kind, c.chunk_index, c.content_hash, c.text_excerpt, ts);
      if (c.vector) {
        const bytes = new Uint8Array(c.vector.buffer, c.vector.byteOffset, c.vector.byteLength);
        upsertVecStmt.run(c.chunk_id, model, dims, bytes, ts);
      }
    }

    bumpReadVersion(db);
    db.exec("COMMIT");
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // ignore
    }
    throw err;
  }
}

export interface LoadedEmbeddingRow {
  chunk_id: string;
  tweet_id: string;
  source_kind: string;
  vector: Float32Array;
}

export function loadActiveEmbeddings(model: string, dims: number): {
  readVersion: number;
  rows: LoadedEmbeddingRow[];
  mismatchedModels: string[];
} {
  return withExistingKnowledgeDbReadOnly({ readVersion: 0, rows: [], mismatchedModels: [] }, (db) => {
    const rvRow = db.prepare("SELECT value FROM knowledge_meta WHERE key = 'read_version'").get() as
      | { value: string }
      | undefined;
    const readVersion = Number.parseInt(rvRow?.value || "1", 10) || 1;
    const models = db
      .prepare("SELECT DISTINCT model FROM chunk_embeddings")
      .all() as { model: string }[];
    const mismatchedModels = models.map((m) => m.model).filter((m) => m !== model);

    const rawRows = db
      .prepare(
        `SELECT c.chunk_id, c.tweet_id, c.source_kind, e.vector
         FROM chunk_embeddings e
         JOIN knowledge_chunks c ON c.chunk_id = e.chunk_id
         WHERE e.model = ? AND e.dims = ?`
      )
      .all(model, dims) as {
      chunk_id: string;
      tweet_id: string;
      source_kind: string;
      vector: Uint8Array;
    }[];

    const rows: LoadedEmbeddingRow[] = [];
    for (const r of rawRows) {
      if (r.vector.byteLength !== dims * 4) continue;
      const copy = new Uint8Array(r.vector.byteLength);
      copy.set(r.vector);
      rows.push({
        chunk_id: r.chunk_id,
        tweet_id: r.tweet_id,
        source_kind: r.source_kind,
        vector: new Float32Array(copy.buffer),
      });
    }
    return { readVersion, rows, mismatchedModels };
  });
}

export function getEmbeddingStats(): {
  totalChunks: number;
  totalVectors: number;
  models: { model: string; dims: number; count: number }[];
} {
  return withExistingKnowledgeDbReadOnly({ totalChunks: 0, totalVectors: 0, models: [] }, (db) => {
    const totalChunks = (
      db.prepare("SELECT COUNT(*) AS c FROM knowledge_chunks").get() as { c: number }
    ).c;
    const models = db
      .prepare(
        "SELECT model, dims, COUNT(*) AS count FROM chunk_embeddings GROUP BY model, dims ORDER BY count DESC"
      )
      .all() as { model: string; dims: number; count: number }[];
    const totalVectors = models.reduce((acc, m) => acc + m.count, 0);
    return { totalChunks, totalVectors, models };
  });
}

// ============================================================================
// Direction A (001 Phase 2): Bookmark Annotations, Custom Tags & Collections
// ============================================================================

export type ReadStatus = "unread" | "reading" | "read" | "archived";
const VALID_READ_STATUSES = new Set<ReadStatus>(["unread", "reading", "read", "archived"]);
const MAX_NOTE_CHARS = 50_000;
const MAX_SUMMARY_CHARS = 500;
const MAX_TAG_CHARS = 40;
const MAX_TAGS_PER_BOOKMARK = 20;

export interface BookmarkAnnotationRecord {
  tweetId: string;
  noteMd: string;
  summary: string;
  starred: boolean;
  readStatus: ReadStatus;
  source: "web" | "mcp" | "cli";
  createdAt: string;
  updatedAt: string;
}

export interface NoteRevisionRecord {
  id: number;
  tweetId: string;
  previousNoteMd: string;
  reason: string;
  createdAt: string;
}

export interface CollectionRecord {
  id: string;
  name: string;
  description: string;
  position: number;
  count: number;
  createdAt: string;
  updatedAt: string;
}

export interface BookmarkAiSummaryRecord {
  tweetId: string;
  oneLiner: string;
  keyPoints: string[];
  keywords: string[];
  valueNote: string;
  model: string;
  sourceHash: string;
  imageCount: number;
  inputSources: string[];
  createdAt: string;
  updatedAt: string;
}

export interface BookmarkKnowledgeOverlay {
  readVersion: number;
  annotations: Map<string, BookmarkAnnotationRecord>;
  aiSummaries: Map<string, BookmarkAiSummaryRecord>;
  tagsByTweet: Map<string, string[]>;
  collections: CollectionRecord[];
  collectionsByTweet: Map<string, { id: string; name: string }[]>;
}

export function loadBookmarkKnowledgeOverlay(): BookmarkKnowledgeOverlay {
  const empty: BookmarkKnowledgeOverlay = {
    readVersion: 0,
    annotations: new Map(),
    aiSummaries: new Map(),
    tagsByTweet: new Map(),
    collections: [],
    collectionsByTweet: new Map(),
  };

  return withExistingKnowledgeDbReadOnly(empty, (db) => {
    const rvRow = db.prepare("SELECT value FROM knowledge_meta WHERE key = 'read_version'").get() as
      | { value: string }
      | undefined;
    const readVersion = Number.parseInt(rvRow?.value || "1", 10) || 1;

    const annotations = new Map<string, BookmarkAnnotationRecord>();
    const aiSummaries = new Map<string, BookmarkAiSummaryRecord>();
    const tagsByTweet = new Map<string, string[]>();
    const collections: CollectionRecord[] = [];
    const collectionsByTweet = new Map<string, { id: string; name: string }[]>();

    // Gracefully handle DBs at schema <4 without forcing migration in read-only path
    const hasAnnotationsTable = Boolean(
      db
        .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'bookmark_annotations'")
        .get()
    );
    if (!hasAnnotationsTable) {
      return { readVersion, annotations, aiSummaries, tagsByTweet, collections, collectionsByTweet };
    }

    const annRows = db
      .prepare(
        `SELECT tweet_id, note_md, summary, starred, read_status, source, created_at, updated_at
         FROM bookmark_annotations
         WHERE deleted_at IS NULL`
      )
      .all() as {
      tweet_id: string;
      note_md: string;
      summary: string;
      starred: number;
      read_status: string;
      source: string;
      created_at: string;
      updated_at: string;
    }[];

    for (const r of annRows) {
      const rs = VALID_READ_STATUSES.has(r.read_status as ReadStatus)
        ? (r.read_status as ReadStatus)
        : "unread";
      const src = r.source === "mcp" || r.source === "cli" ? r.source : "web";
      annotations.set(r.tweet_id, {
        tweetId: r.tweet_id,
        noteMd: r.note_md || "",
        summary: r.summary || "",
        starred: r.starred === 1,
        readStatus: rs,
        source: src,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
      });
    }

    const tagRows = db
      .prepare(
        `SELECT tweet_id, tag
         FROM bookmark_tags
         WHERE deleted_at IS NULL
         ORDER BY created_at ASC, tag ASC`
      )
      .all() as { tweet_id: string; tag: string }[];

    for (const r of tagRows) {
      const arr = tagsByTweet.get(r.tweet_id);
      if (arr) arr.push(r.tag);
      else tagsByTweet.set(r.tweet_id, [r.tag]);
    }

    const colRows = db
      .prepare(
        `SELECT c.id, c.name, c.description, c.position, c.created_at, c.updated_at,
                (SELECT COUNT(*) FROM collection_items ci WHERE ci.collection_id = c.id AND ci.deleted_at IS NULL) AS item_count
         FROM collections c
         WHERE c.deleted_at IS NULL
         ORDER BY c.position ASC, c.created_at ASC`
      )
      .all() as {
      id: string;
      name: string;
      description: string;
      position: number;
      created_at: string;
      updated_at: string;
      item_count: number;
    }[];

    const colNameById = new Map<string, string>();
    for (const c of colRows) {
      colNameById.set(c.id, c.name);
      collections.push({
        id: c.id,
        name: c.name,
        description: c.description || "",
        position: c.position || 0,
        count: Number(c.item_count || 0),
        createdAt: c.created_at,
        updatedAt: c.updated_at,
      });
    }

    const itemRows = db
      .prepare(
        `SELECT ci.collection_id, ci.tweet_id
         FROM collection_items ci
         JOIN collections c ON c.id = ci.collection_id
         WHERE ci.deleted_at IS NULL AND c.deleted_at IS NULL
         ORDER BY c.position ASC, ci.added_at ASC`
      )
      .all() as { collection_id: string; tweet_id: string }[];

    for (const it of itemRows) {
      const name = colNameById.get(it.collection_id);
      if (!name) continue;
      const arr = collectionsByTweet.get(it.tweet_id);
      const ref = { id: it.collection_id, name };
      if (arr) arr.push(ref);
      else collectionsByTweet.set(it.tweet_id, [ref]);
    }

    const hasAiSummariesTable = Boolean(
      db
        .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'bookmark_ai_summaries'")
        .get()
    );
    if (hasAiSummariesTable) {
      const sumRows = db
        .prepare(
          `SELECT tweet_id, one_liner, key_points_json, keywords_json, value_note,
                  model, source_hash, image_count, input_sources_json, created_at, updated_at
           FROM bookmark_ai_summaries
           WHERE deleted_at IS NULL`
        )
        .all() as {
        tweet_id: string;
        one_liner: string;
        key_points_json: string;
        keywords_json: string;
        value_note: string;
        model: string;
        source_hash: string;
        image_count: number;
        input_sources_json: string;
        created_at: string;
        updated_at: string;
      }[];

      for (const s of sumRows) {
        if (!s.one_liner) continue;
        aiSummaries.set(s.tweet_id, {
          tweetId: s.tweet_id,
          oneLiner: s.one_liner,
          keyPoints: safeParseStringArray(s.key_points_json),
          keywords: safeParseStringArray(s.keywords_json),
          valueNote: s.value_note || "",
          model: s.model || "",
          sourceHash: s.source_hash || "",
          imageCount: Number(s.image_count || 0),
          inputSources: safeParseStringArray(s.input_sources_json),
          createdAt: s.created_at,
          updatedAt: s.updated_at,
        });
      }
    }

    return { readVersion, annotations, aiSummaries, tagsByTweet, collections, collectionsByTweet };
  });
}

export function upsertBookmarkAnnotation(
  tweetId: string,
  patch: {
    noteMd?: string;
    summary?: string;
    starred?: boolean;
    readStatus?: ReadStatus;
    source?: "web" | "mcp" | "cli";
    revisionReason?: "edit" | "sync_conflict" | "mcp_overwrite";
  }
): BookmarkAnnotationRecord {
  const cleanId = tweetId.trim();
  if (!cleanId) {
    throw new StoreError("INVALID_INPUT", "tweetId 不能为空");
  }
  if (patch.noteMd !== undefined && charLen(patch.noteMd) > MAX_NOTE_CHARS) {
    throw new StoreError("INVALID_INPUT", `个人笔记不能超过 ${MAX_NOTE_CHARS} 字符`);
  }
  if (patch.summary !== undefined && charLen(patch.summary) > MAX_SUMMARY_CHARS) {
    throw new StoreError("INVALID_INPUT", `摘要不能超过 ${MAX_SUMMARY_CHARS} 字符`);
  }
  if (patch.readStatus !== undefined && !VALID_READ_STATUSES.has(patch.readStatus)) {
    throw new StoreError("INVALID_INPUT", `无效的阅读状态 '${String(patch.readStatus)}'`);
  }

  try {
    const db = openKnowledgeDb();
    const ts = nowIso();
    const source = patch.source || "web";

    db.exec("BEGIN IMMEDIATE");
    try {
      const prev = db
        .prepare(
          `SELECT tweet_id, note_md, summary, starred, read_status, source, created_at, updated_at, deleted_at
           FROM bookmark_annotations WHERE tweet_id = ?`
        )
        .get(cleanId) as
        | {
            tweet_id: string;
            note_md: string;
            summary: string;
            starred: number;
            read_status: string;
            source: string;
            created_at: string;
            updated_at: string;
            deleted_at: string | null;
          }
        | undefined;

      const prevNote = prev && prev.deleted_at === null ? prev.note_md || "" : "";
      const nextNote = patch.noteMd !== undefined ? patch.noteMd : prevNote;
      const nextSummary =
        patch.summary !== undefined
          ? patch.summary.trim()
          : prev && prev.deleted_at === null
            ? prev.summary || ""
            : "";
      const nextStarred =
        patch.starred !== undefined
          ? patch.starred
            ? 1
            : 0
          : prev && prev.deleted_at === null
            ? prev.starred
            : 0;
      const nextReadStatus: ReadStatus =
        patch.readStatus !== undefined
          ? patch.readStatus
          : prev && prev.deleted_at === null && VALID_READ_STATUSES.has(prev.read_status as ReadStatus)
            ? (prev.read_status as ReadStatus)
            : "unread";

      // Archive previous non-empty note before overwriting to protect against accidental loss
      if (patch.noteMd !== undefined && prevNote.trim().length > 0 && prevNote !== nextNote) {
        const reason = patch.revisionReason || (source === "mcp" ? "mcp_overwrite" : "edit");
        db.prepare(
          `INSERT INTO note_revisions (tweet_id, previous_note_md, reason, created_at)
           VALUES (?, ?, ?, ?)`
        ).run(cleanId, prevNote, reason, ts);
      }

      const createdAt = prev ? prev.created_at : ts;
      db.prepare(
        `INSERT INTO bookmark_annotations
         (tweet_id, note_md, summary, starred, read_status, source, created_at, updated_at, deleted_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)
         ON CONFLICT(tweet_id) DO UPDATE SET
           note_md = excluded.note_md,
           summary = excluded.summary,
           starred = excluded.starred,
           read_status = excluded.read_status,
           source = excluded.source,
           updated_at = excluded.updated_at,
           deleted_at = NULL`
      ).run(cleanId, nextNote, nextSummary, nextStarred, nextReadStatus, source, createdAt, ts);

      bumpReadVersion(db);
      db.exec("COMMIT");

      return {
        tweetId: cleanId,
        noteMd: nextNote,
        summary: nextSummary,
        starred: nextStarred === 1,
        readStatus: nextReadStatus,
        source,
        createdAt,
        updatedAt: ts,
      };
    } catch (err) {
      try {
        db.exec("ROLLBACK");
      } catch {
        // ignore
      }
      throw err;
    }
  } catch (err) {
    throw classifySqliteError(err);
  }
}

export function getNoteRevisions(tweetId: string, limit = 20): NoteRevisionRecord[] {
  const cleanId = tweetId.trim();
  if (!cleanId) return [];
  const safeLimit = Math.min(50, Math.max(1, limit));
  return withExistingKnowledgeDbReadOnly([], (db) => {
    const rows = db
      .prepare(
        `SELECT id, tweet_id, previous_note_md, reason, created_at
         FROM note_revisions
         WHERE tweet_id = ?
         ORDER BY id DESC
         LIMIT ?`
      )
      .all(cleanId, safeLimit) as {
      id: number;
      tweet_id: string;
      previous_note_md: string;
      reason: string;
      created_at: string;
    }[];
    return rows.map((r) => ({
      id: Number(r.id),
      tweetId: r.tweet_id,
      previousNoteMd: r.previous_note_md,
      reason: r.reason,
      createdAt: r.created_at,
    }));
  });
}

function normalizeCustomTag(raw: string): string {
  const clean = raw.normalize("NFC").trim().replace(/\s+/g, " ");
  if (!clean || charLen(clean) > MAX_TAG_CHARS) {
    throw new StoreError("INVALID_INPUT", `标签须为 1-${MAX_TAG_CHARS} 字符`);
  }
  if (/[,\r\n]/.test(clean)) {
    throw new StoreError("INVALID_INPUT", "标签不能包含逗号或换行符");
  }
  return clean;
}

export function updateBookmarkTags(
  tweetId: string,
  ops: { add?: string[]; remove?: string[] }
): string[] {
  const cleanId = tweetId.trim();
  if (!cleanId) {
    throw new StoreError("INVALID_INPUT", "tweetId 不能为空");
  }
  const toAdd = (ops.add || []).map(normalizeCustomTag);
  const toRemove = (ops.remove || []).map(normalizeCustomTag);

  try {
    const db = openKnowledgeDb();
    const ts = nowIso();
    db.exec("BEGIN IMMEDIATE");
    try {
      for (const tag of toRemove) {
        db.prepare(
          `UPDATE bookmark_tags SET deleted_at = ?, updated_at = ?
           WHERE tweet_id = ? AND tag = ? AND deleted_at IS NULL`
        ).run(ts, ts, cleanId, tag);
      }

      for (const tag of toAdd) {
        db.prepare(
          `INSERT INTO bookmark_tags (tweet_id, tag, created_at, updated_at, deleted_at)
           VALUES (?, ?, ?, ?, NULL)
           ON CONFLICT(tweet_id, tag) DO UPDATE SET
             tag = excluded.tag,
             updated_at = excluded.updated_at,
             deleted_at = NULL`
        ).run(cleanId, tag, ts, ts);
      }

      const active = db
        .prepare(
          `SELECT tag FROM bookmark_tags
           WHERE tweet_id = ? AND deleted_at IS NULL
           ORDER BY created_at ASC, tag ASC`
        )
        .all(cleanId) as { tag: string }[];

      if (active.length > MAX_TAGS_PER_BOOKMARK) {
        throw new StoreError("INVALID_INPUT", `单条书签最多关联 ${MAX_TAGS_PER_BOOKMARK} 个自定义标签`);
      }

      bumpReadVersion(db);
      db.exec("COMMIT");
      return active.map((r) => r.tag);
    } catch (err) {
      try {
        db.exec("ROLLBACK");
      } catch {
        // ignore
      }
      throw err;
    }
  } catch (err) {
    throw classifySqliteError(err);
  }
}

export function listCollections(): CollectionRecord[] {
  return loadBookmarkKnowledgeOverlay().collections;
}

function makeCollectionId(name: string): string {
  const ascii = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 28);
  const suffix = crypto.randomBytes(3).toString("hex");
  return ascii ? `col-${ascii}-${suffix}` : `col-${suffix}`;
}

export function createCollection(input: { name: string; description?: string }): CollectionRecord {
  const name = (input.name || "").normalize("NFC").trim();
  const description = (input.description || "").normalize("NFC").trim();
  if (!name || charLen(name) > 80) {
    throw new StoreError("INVALID_INPUT", "合集名称须为 1-80 字符");
  }
  if (charLen(description) > 500) {
    throw new StoreError("INVALID_INPUT", "合集描述不能超过 500 字符");
  }

  try {
    const db = openKnowledgeDb();
    const ts = nowIso();
    db.exec("BEGIN IMMEDIATE");
    try {
      const dup = db
        .prepare("SELECT id FROM collections WHERE deleted_at IS NULL AND LOWER(name) = LOWER(?)")
        .get(name) as { id: string } | undefined;
      if (dup) {
        throw new StoreError("DUPLICATE_ENTRY", `已存在同名合集 '${name}'`, { existingId: dup.id });
      }
      const maxPos = (
        db.prepare("SELECT COALESCE(MAX(position), -1) AS m FROM collections WHERE deleted_at IS NULL").get() as {
          m: number;
        }
      ).m;
      const id = makeCollectionId(name);
      const pos = Number(maxPos) + 1;

      db.prepare(
        `INSERT INTO collections (id, name, description, position, created_at, updated_at, deleted_at)
         VALUES (?, ?, ?, ?, ?, ?, NULL)`
      ).run(id, name, description, pos, ts, ts);

      bumpReadVersion(db);
      db.exec("COMMIT");
      return { id, name, description, position: pos, count: 0, createdAt: ts, updatedAt: ts };
    } catch (err) {
      try {
        db.exec("ROLLBACK");
      } catch {
        // ignore
      }
      throw err;
    }
  } catch (err) {
    throw classifySqliteError(err);
  }
}

export function updateCollection(
  id: string,
  patch: { name?: string; description?: string }
): CollectionRecord {
  const cleanId = id.trim();
  if (!cleanId) throw new StoreError("INVALID_INPUT", "合集 ID 不能为空");
  if (patch.name !== undefined) {
    const trimmed = patch.name.normalize("NFC").trim();
    if (!trimmed || charLen(trimmed) > 80) {
      throw new StoreError("INVALID_INPUT", "合集名称须为 1-80 字符");
    }
  }
  if (patch.description !== undefined && charLen(patch.description) > 500) {
    throw new StoreError("INVALID_INPUT", "合集描述不能超过 500 字符");
  }

  try {
    const db = openKnowledgeDb();
    const ts = nowIso();
    db.exec("BEGIN IMMEDIATE");
    try {
      const cur = db
        .prepare("SELECT id, name, description, position, created_at FROM collections WHERE id = ? AND deleted_at IS NULL")
        .get(cleanId) as
        | { id: string; name: string; description: string; position: number; created_at: string }
        | undefined;
      if (!cur) throw new StoreError("NOT_FOUND", `未找到合集 '${cleanId}'`);

      const nextName = patch.name !== undefined ? patch.name.normalize("NFC").trim() : cur.name;
      const nextDesc = patch.description !== undefined ? patch.description.normalize("NFC").trim() : cur.description;

      if (nextName.toLowerCase() !== cur.name.toLowerCase()) {
        const dup = db
          .prepare("SELECT id FROM collections WHERE deleted_at IS NULL AND LOWER(name) = LOWER(?) AND id != ?")
          .get(nextName, cleanId) as { id: string } | undefined;
        if (dup) {
          throw new StoreError("DUPLICATE_ENTRY", `已存在同名合集 '${nextName}'`, { existingId: dup.id });
        }
      }

      db.prepare("UPDATE collections SET name = ?, description = ?, updated_at = ? WHERE id = ?").run(
        nextName,
        nextDesc,
        ts,
        cleanId
      );
      const countRow = db
        .prepare("SELECT COUNT(*) AS c FROM collection_items WHERE collection_id = ? AND deleted_at IS NULL")
        .get(cleanId) as { c: number };
      bumpReadVersion(db);
      db.exec("COMMIT");

      return {
        id: cleanId,
        name: nextName,
        description: nextDesc,
        position: cur.position,
        count: Number(countRow.c || 0),
        createdAt: cur.created_at,
        updatedAt: ts,
      };
    } catch (err) {
      try {
        db.exec("ROLLBACK");
      } catch {
        // ignore
      }
      throw err;
    }
  } catch (err) {
    throw classifySqliteError(err);
  }
}

export function deleteCollection(id: string): { deleted: boolean; id: string } {
  const cleanId = id.trim();
  if (!cleanId) throw new StoreError("INVALID_INPUT", "合集 ID 不能为空");

  try {
    const db = openKnowledgeDb();
    const ts = nowIso();
    db.exec("BEGIN IMMEDIATE");
    try {
      const cur = db
        .prepare("SELECT id FROM collections WHERE id = ? AND deleted_at IS NULL")
        .get(cleanId) as { id: string } | undefined;
      if (!cur) throw new StoreError("NOT_FOUND", `未找到合集 '${cleanId}'`);

      db.prepare("UPDATE collections SET deleted_at = ?, updated_at = ? WHERE id = ?").run(ts, ts, cleanId);
      db.prepare("UPDATE collection_items SET deleted_at = ?, updated_at = ? WHERE collection_id = ? AND deleted_at IS NULL").run(
        ts,
        ts,
        cleanId
      );
      bumpReadVersion(db);
      db.exec("COMMIT");
      return { deleted: true, id: cleanId };
    } catch (err) {
      try {
        db.exec("ROLLBACK");
      } catch {
        // ignore
      }
      throw err;
    }
  } catch (err) {
    throw classifySqliteError(err);
  }
}

export function setCollectionItem(
  collectionId: string,
  tweetId: string,
  present: boolean
): { collectionId: string; tweetId: string; present: boolean; collections: { id: string; name: string }[] } {
  const cleanCol = collectionId.trim();
  const cleanTweet = tweetId.trim();
  if (!cleanCol || !cleanTweet) {
    throw new StoreError("INVALID_INPUT", "collectionId 与 tweetId 均不能为空");
  }

  try {
    const db = openKnowledgeDb();
    const ts = nowIso();
    db.exec("BEGIN IMMEDIATE");
    try {
      const col = db
        .prepare("SELECT id FROM collections WHERE id = ? AND deleted_at IS NULL")
        .get(cleanCol) as { id: string } | undefined;
      if (!col) throw new StoreError("NOT_FOUND", `未找到合集 '${cleanCol}'`);

      if (present) {
        db.prepare(
          `INSERT INTO collection_items (collection_id, tweet_id, position, added_at, updated_at, deleted_at)
           VALUES (?, ?, 0, ?, ?, NULL)
           ON CONFLICT(collection_id, tweet_id) DO UPDATE SET
             updated_at = excluded.updated_at,
             deleted_at = NULL`
        ).run(cleanCol, cleanTweet, ts, ts);
      } else {
        db.prepare(
          `UPDATE collection_items SET deleted_at = ?, updated_at = ?
           WHERE collection_id = ? AND tweet_id = ? AND deleted_at IS NULL`
        ).run(ts, ts, cleanCol, cleanTweet);
      }

      const rows = db
        .prepare(
          `SELECT c.id, c.name
           FROM collection_items ci
           JOIN collections c ON c.id = ci.collection_id
           WHERE ci.tweet_id = ? AND ci.deleted_at IS NULL AND c.deleted_at IS NULL
           ORDER BY c.position ASC, ci.added_at ASC`
        )
        .all(cleanTweet) as { id: string; name: string }[];

      bumpReadVersion(db);
      db.exec("COMMIT");
      return { collectionId: cleanCol, tweetId: cleanTweet, present, collections: rows };
    } catch (err) {
      try {
        db.exec("ROLLBACK");
      } catch {
        // ignore
      }
      throw err;
    }
  } catch (err) {
    throw classifySqliteError(err);
  }
}

// ============================================================================
// Direction A (002 T018): Opt-in Local Learning Dashboard & Backlink Counts
// ============================================================================

export function getLearningBacklinkCounts(scopeArg = "global"): Map<string, number> {
  const empty = new Map<string, number>();
  if (!isLearningEnabled() || !isLearningUiEnabled()) return empty;
  const scope = validateScope(scopeArg);
  if (!isScopeAuthorized(scope)) return empty;

  return withExistingKnowledgeDbReadOnly(empty, (db) => {
    const rawScopes = scope === "global" ? ["global"] : [scope, "global"];
    const scopes = rawScopes.filter((s) => isScopeAuthorized(s));
    if (scopes.length === 0) return empty;
    const placeholders = scopes.map(() => "?").join(",");

    const rows = db
      .prepare(
        `SELECT s.tweet_id, COUNT(DISTINCT e.knowledge_id) AS c
         FROM knowledge_sources s
         JOIN knowledge_entries e ON e.knowledge_id = s.knowledge_id AND e.current_version = s.version
         WHERE e.deleted_at IS NULL AND s.kind = 'bookmark' AND s.tweet_id IS NOT NULL
           AND e.scope IN (${placeholders})
         GROUP BY s.tweet_id`
      )
      .all(...scopes) as { tweet_id: string; c: number }[];

    const out = new Map<string, number>();
    for (const r of rows) {
      out.set(r.tweet_id, Number(r.c || 0));
    }
    return out;
  });
}

export interface LearningDashboardEntry {
  knowledge_id: string;
  scope: string;
  current_version: number;
  head_event_id: string;
  state: "active" | "withdrawn";
  role: "decision" | "caution";
  question: string;
  conclusion: string;
  topics: string[];
  acceptance: AcceptanceState;
  evidence: EvidenceState;
  practice: PracticeState;
  constraints: string[];
  applies_when: string[];
  rejected_options: RejectedOption[];
  sources: ResolvedSource[];
  created_at: string;
  updated_at: string;
}

export interface LearningDashboardData {
  scope: string;
  stats: {
    activeEntries: number;
    confirmedDecisions: number;
    cautionEntries: number;
    withdrawnEntries: number;
    activeAliases: number;
    activeFeedback: number;
    totalEvents: number;
    undoneEvents: number;
    traces: number;
  };
  entries: LearningDashboardEntry[];
  aliases: {
    alias_id: string;
    scope: string;
    intent: string;
    term: string;
    expansion: string;
    relation: AliasRelation;
    head_event_id: string;
    updated_at: string;
  }[];
  feedback: {
    feedback_id: string;
    scope: string;
    intent: string;
    tweet_id: string;
    direction: FeedbackDirection;
    reason: string;
    learning_event_id: string;
    created_at: string;
  }[];
}

export function getLearningDashboard(scopeArg = "global"): LearningDashboardData {
  if (!isLearningEnabled() || !isLearningUiEnabled()) {
    throw new StoreError("DISABLED", "本地知识演化视图未启用");
  }
  const scope = validateScope(scopeArg);
  if (!isScopeAuthorized(scope)) {
    throw new StoreError("NOT_FOUND", `未授权访问 scope '${scope}'`);
  }

  const empty: LearningDashboardData = {
    scope,
    stats: {
      activeEntries: 0,
      confirmedDecisions: 0,
      cautionEntries: 0,
      withdrawnEntries: 0,
      activeAliases: 0,
      activeFeedback: 0,
      totalEvents: 0,
      undoneEvents: 0,
      traces: 0,
    },
    entries: [],
    aliases: [],
    feedback: [],
  };

  return withExistingKnowledgeDbReadOnly(empty, (db) => {
    const rawScopes = scope === "global" ? ["global"] : [scope, "global"];
    const scopes = rawScopes.filter((s) => isScopeAuthorized(s));
    if (scopes.length === 0) return empty;
    const placeholders = scopes.map(() => "?").join(",");

    const rows = db
      .prepare(
        `SELECT e.knowledge_id, e.scope, e.topics_json, e.current_version, e.head_event_id,
                e.created_at, e.updated_at, e.deleted_at, r.snapshot_json
         FROM knowledge_entries e
         JOIN knowledge_revisions r ON r.knowledge_id = e.knowledge_id AND r.version = e.current_version
         WHERE e.scope IN (${placeholders})
         ORDER BY CASE WHEN e.deleted_at IS NULL THEN 0 ELSE 1 END, e.updated_at DESC
         LIMIT 120`
      )
      .all(...scopes) as {
      knowledge_id: string;
      scope: string;
      topics_json: string;
      current_version: number;
      head_event_id: string;
      created_at: string;
      updated_at: string;
      deleted_at: string | null;
      snapshot_json: string;
    }[];

    const srcStmt = db.prepare(
      `SELECT kind, tweet_id, author_handle, url, locator, claim, detail
       FROM knowledge_sources
       WHERE knowledge_id = ? AND version = ?
       ORDER BY ordinal ASC`
    );

    let activeEntries = 0;
    let confirmedDecisions = 0;
    let cautionEntries = 0;
    let withdrawnEntries = 0;

    const entries: LearningDashboardEntry[] = rows.map((r) => {
      const snap = JSON.parse(r.snapshot_json) as StoredEntrySnapshot;
      const srcRows = srcStmt.all(r.knowledge_id, r.current_version) as {
        kind: SourceKind;
        tweet_id: string | null;
        author_handle: string | null;
        url: string | null;
        locator: string | null;
        claim: string;
        detail: string | null;
      }[];
      const sources: ResolvedSource[] = srcRows.map((s) => ({
        kind: s.kind,
        ...(s.tweet_id ? { tweet_id: s.tweet_id } : {}),
        ...(s.author_handle ? { author_handle: s.author_handle } : {}),
        ...(s.url ? { url: s.url } : {}),
        ...(s.locator ? { locator: s.locator } : {}),
        claim: s.claim,
        ...(s.detail ? { detail: s.detail } : {}),
      }));

      const state: "active" | "withdrawn" = r.deleted_at ? "withdrawn" : "active";
      const role: "decision" | "caution" =
        snap.acceptance === "rejected" || snap.practice === "failed" ? "caution" : "decision";

      if (state === "active") {
        activeEntries++;
        if (role === "decision" && snap.acceptance === "confirmed") confirmedDecisions++;
        else cautionEntries++;
      } else {
        withdrawnEntries++;
      }

      return {
        knowledge_id: r.knowledge_id,
        scope: r.scope,
        current_version: r.current_version,
        head_event_id: r.head_event_id,
        state,
        role,
        question: snap.question,
        conclusion: snap.conclusion,
        topics: snap.topics || (JSON.parse(r.topics_json) as string[]),
        acceptance: snap.acceptance,
        evidence: snap.evidence,
        practice: snap.practice,
        constraints: snap.constraints || [],
        applies_when: snap.applies_when || [],
        rejected_options: snap.rejected_options || [],
        sources,
        created_at: r.created_at,
        updated_at: r.updated_at,
      };
    });

    const aliases = db
      .prepare(
        `SELECT alias_id, scope, intent, term, expansion, relation, head_event_id, updated_at
         FROM query_aliases
         WHERE deleted_at IS NULL AND scope IN (${placeholders})
         ORDER BY updated_at DESC
         LIMIT 100`
      )
      .all(...scopes) as LearningDashboardData["aliases"];

    const feedback = db
      .prepare(
        `SELECT feedback_id, scope, intent, tweet_id, direction, reason, learning_event_id, created_at
         FROM retrieval_feedback
         WHERE deleted_at IS NULL AND scope = ?
         ORDER BY created_at DESC
         LIMIT 100`
      )
      .all(scope) as LearningDashboardData["feedback"];

    const totalEvents = (
      db.prepare("SELECT COUNT(*) AS c FROM learning_events").get() as { c: number }
    ).c;
    const undoneEvents = (
      db.prepare("SELECT COUNT(*) AS c FROM learning_events WHERE undo_of IS NOT NULL").get() as { c: number }
    ).c;
    const traces = (
      db.prepare("SELECT COUNT(*) AS c FROM interaction_logs").get() as { c: number }
    ).c;

    return {
      scope,
      stats: {
        activeEntries,
        confirmedDecisions,
        cautionEntries,
        withdrawnEntries,
        activeAliases: aliases.length,
        activeFeedback: feedback.length,
        totalEvents,
        undoneEvents,
        traces,
      },
      entries,
      aliases,
      feedback,
    };
  });
}

// === Spec 003: Bookmark AI Summaries Storage ===

function safeParseStringArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map((v) => String(v ?? "").trim()).filter(Boolean);
  } catch {
    return [];
  }
}

export function getBookmarkAiSummary(tweetId: string): BookmarkAiSummaryRecord | null {
  const cleanId = tweetId.trim();
  if (!cleanId) return null;
  return withExistingKnowledgeDbReadOnly(null, (db) => {
    const hasTable = Boolean(
      db
        .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'bookmark_ai_summaries'")
        .get()
    );
    if (!hasTable) return null;
    const row = db
      .prepare(
        `SELECT tweet_id, one_liner, key_points_json, keywords_json, value_note,
                model, source_hash, image_count, input_sources_json, created_at, updated_at
         FROM bookmark_ai_summaries
         WHERE tweet_id = ? AND deleted_at IS NULL`
      )
      .get(cleanId) as
      | {
          tweet_id: string;
          one_liner: string;
          key_points_json: string;
          keywords_json: string;
          value_note: string;
          model: string;
          source_hash: string;
          image_count: number;
          input_sources_json: string;
          created_at: string;
          updated_at: string;
        }
      | undefined;
    if (!row || !row.one_liner) return null;
    return {
      tweetId: row.tweet_id,
      oneLiner: row.one_liner,
      keyPoints: safeParseStringArray(row.key_points_json),
      keywords: safeParseStringArray(row.keywords_json),
      valueNote: row.value_note || "",
      model: row.model || "",
      sourceHash: row.source_hash || "",
      imageCount: Number(row.image_count || 0),
      inputSources: safeParseStringArray(row.input_sources_json),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  });
}

export function upsertBookmarkAiSummary(input: {
  tweetId: string;
  oneLiner: string;
  keyPoints: string[];
  keywords: string[];
  valueNote?: string;
  model: string;
  sourceHash: string;
  imageCount: number;
  inputSources: string[];
}): BookmarkAiSummaryRecord {
  const cleanId = input.tweetId.trim();
  const oneLiner = input.oneLiner.trim();
  if (!cleanId) {
    throw new StoreError("INVALID_INPUT", "tweetId 不能为空");
  }
  if (!oneLiner) {
    throw new StoreError("INVALID_INPUT", "oneLiner 不能为空");
  }
  const keyPoints = input.keyPoints.map((s) => s.trim()).filter(Boolean).slice(0, 8);
  const keywords = Array.from(new Set(input.keywords.map((s) => s.trim()).filter(Boolean))).slice(0, 10);
  const valueNote = (input.valueNote || "").trim();
  const inputSources = Array.from(new Set(input.inputSources.map((s) => s.trim()).filter(Boolean)));
  const imageCount = Math.max(0, Math.floor(Number(input.imageCount) || 0));
  const now = nowIso();

  const db = openKnowledgeDb();
  db.exec("BEGIN IMMEDIATE");
  try {
    const prev = db
      .prepare("SELECT created_at FROM bookmark_ai_summaries WHERE tweet_id = ?")
      .get(cleanId) as { created_at: string } | undefined;
    const createdAt = prev?.created_at || now;

    db.prepare(
      `INSERT INTO bookmark_ai_summaries
       (tweet_id, one_liner, key_points_json, keywords_json, value_note, model, source_hash, image_count, input_sources_json, created_at, updated_at, deleted_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
       ON CONFLICT(tweet_id) DO UPDATE SET
         one_liner = excluded.one_liner,
         key_points_json = excluded.key_points_json,
         keywords_json = excluded.keywords_json,
         value_note = excluded.value_note,
         model = excluded.model,
         source_hash = excluded.source_hash,
         image_count = excluded.image_count,
         input_sources_json = excluded.input_sources_json,
         updated_at = excluded.updated_at,
         deleted_at = NULL`
    ).run(
      cleanId,
      oneLiner,
      JSON.stringify(keyPoints),
      JSON.stringify(keywords),
      valueNote,
      input.model.trim(),
      input.sourceHash.trim(),
      imageCount,
      JSON.stringify(inputSources),
      createdAt,
      now
    );

    bumpReadVersion(db);
    db.exec("COMMIT");

    return {
      tweetId: cleanId,
      oneLiner,
      keyPoints,
      keywords,
      valueNote,
      model: input.model.trim(),
      sourceHash: input.sourceHash.trim(),
      imageCount,
      inputSources,
      createdAt,
      updatedAt: now,
    };
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // ignore
    }
    throw err;
  }
}

export function deleteBookmarkAiSummary(tweetId: string): { deleted: boolean } {
  const cleanId = tweetId.trim();
  if (!cleanId) return { deleted: false };
  const db = openKnowledgeDb();
  const now = nowIso();
  db.exec("BEGIN IMMEDIATE");
  try {
    const res = db
      .prepare(
        `UPDATE bookmark_ai_summaries
         SET deleted_at = ?, updated_at = ?
         WHERE tweet_id = ? AND deleted_at IS NULL`
      )
      .run(now, now, cleanId);
    const deleted = Number(res.changes || 0) > 0;
    if (deleted) {
      bumpReadVersion(db);
    }
    db.exec("COMMIT");
    return { deleted };
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // ignore
    }
    throw err;
  }
}

export function getAiSummaryStats(): {
  totalSummarized: number;
  byModel: Record<string, number>;
  withImages: number;
  lastUpdatedAt: string | null;
} {
  const empty = { totalSummarized: 0, byModel: {}, withImages: 0, lastUpdatedAt: null };
  return withExistingKnowledgeDbReadOnly(empty, (db) => {
    const hasTable = Boolean(
      db
        .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'bookmark_ai_summaries'")
        .get()
    );
    if (!hasTable) return empty;
    const agg = db
      .prepare(
        `SELECT COUNT(*) AS total,
                SUM(CASE WHEN image_count > 0 THEN 1 ELSE 0 END) AS with_images,
                MAX(updated_at) AS last_updated
         FROM bookmark_ai_summaries
         WHERE deleted_at IS NULL`
      )
      .get() as { total: number; with_images: number | null; last_updated: string | null } | undefined;

    const modelRows = db
      .prepare(
        `SELECT model, COUNT(*) AS c
         FROM bookmark_ai_summaries
         WHERE deleted_at IS NULL
         GROUP BY model
         ORDER BY c DESC`
      )
      .all() as { model: string; c: number }[];

    const byModel: Record<string, number> = {};
    for (const r of modelRows) {
      byModel[r.model || "unknown"] = Number(r.c || 0);
    }
    return {
      totalSummarized: Number(agg?.total || 0),
      byModel,
      withImages: Number(agg?.with_images || 0),
      lastUpdatedAt: agg?.last_updated || null,
    };
  });
}
