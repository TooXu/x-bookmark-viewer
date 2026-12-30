import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const root = path.resolve(__dirname, "../..");
const REPO_ROOT = path.basename(root) === "dist-mcp" ? path.dirname(root) : root;

let loaded = false;

/**
 * Lightweight zero-dependency loader for `.env.local` (and `.env` fallback).
 * Never overrides variables already present in `process.env` (so systemd / shell env always wins).
 */
export function loadLocalEnv(rootDir: string = REPO_ROOT): void {
  if (loaded && rootDir === REPO_ROOT) return;
  if (rootDir === REPO_ROOT) loaded = true;

  for (const filename of [".env.local", ".env"]) {
    const filePath = path.join(rootDir, filename);
    if (!fs.existsSync(filePath)) continue;
    let raw: string;
    try {
      raw = fs.readFileSync(filePath, "utf-8");
    } catch {
      continue;
    }
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eqIdx = trimmed.indexOf("=");
      if (eqIdx <= 0) continue;
      const key = trimmed.slice(0, eqIdx).replace(/^export\s+/, "").trim();
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
      if (process.env[key] !== undefined && process.env[key] !== "") continue;

      let value = trimmed.slice(eqIdx + 1).trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      } else {
        const hashIdx = value.indexOf(" #");
        if (hashIdx !== -1) value = value.slice(0, hashIdx).trim();
      }
      process.env[key] = value;
    }
  }
}
