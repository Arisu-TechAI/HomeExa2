import crypto from "crypto";
import fs from "fs";
import path from "path";
import zlib from "zlib";
import type { MediaFileMetadata } from "../src/types/marketplace.js";
import { db, type SqlExecutor } from "./db.js";

export type MediaPurpose =
  | "avatar"
  | "provider_document"
  | "service_image"
  | "completion_proof"
  | "review_photo"
  | "gallery";

export type MediaAccessScope = "public" | "restricted";

export interface StoredMediaRecord {
  id: string;
  ownerUserId: string;
  purpose: MediaPurpose;
  accessScope: MediaAccessScope;
  originalName: string;
  mimeType: string;
  originalBytes: number;
  storedBytes: number;
  buffer: Buffer;
  createdAt: string;
}

export interface EmbeddedBackupImage {
  path: string;
  filename: string;
  mimeType: string;
  base64: string;
}

export interface EmbeddedBackupMediaRow {
  id: string;
  ownerUserId: string;
  purpose: MediaPurpose;
  accessScope: MediaAccessScope;
  originalName: string;
  mimeType: string;
  originalBytes: number;
  storedBytes: number;
  compression: string;
  contentBase64: string;
  createdAt: string;
}

interface MediaRow {
  id: string;
  owner_user_id: string;
  purpose: MediaPurpose;
  access_scope: MediaAccessScope;
  original_name: string;
  mime_type: string;
  original_bytes: number;
  stored_bytes: number;
  compression: string;
  content_base64: string;
  created_at: string;
}

const ALLOWED_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/webp",
  "image/gif",
  "application/pdf",
]);

const IMAGE_EXT_BY_MIME: Record<string, string> = {
  "image/jpeg": ".jpg",
  "image/jpg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
  "image/gif": ".gif",
};

const MIME_BY_IMAGE_EXT: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

const MAX_RAW_FILE_BYTES = 5 * 1024 * 1024;

export function getPublicUploadsDir(): string {
  return path.resolve(process.cwd(), "public", "uploads");
}

export function ensurePublicUploadsDir(): string {
  const dir = getPublicUploadsDir();
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

export function resolveConfinedUploadPath(filename: string): string | null {
  const trimmed = filename.trim();
  if (!trimmed || trimmed.includes("..") || trimmed.includes("/") || trimmed.includes("\\")) {
    return null;
  }
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,180}$/.test(trimmed)) {
    return null;
  }
  const ext = path.extname(trimmed).toLowerCase();
  if (!MIME_BY_IMAGE_EXT[ext]) {
    return null;
  }
  const uploadsDir = getPublicUploadsDir();
  const resolved = path.resolve(uploadsDir, trimmed);
  if (!resolved.startsWith(uploadsDir + path.sep)) {
    return null;
  }
  return resolved;
}

export function parseBase64DataUrl(
  dataUrl: string,
): { mimeType: string; buffer: Buffer } | null {
  const trimmed = dataUrl.trim();
  if (/^blob:/i.test(trimmed)) return null;
  const match = /^data:([a-z0-9.+/-]+);base64,([A-Za-z0-9+/=]+)$/i.exec(trimmed);
  if (!match) return null;
  const mimeType = match[1].toLowerCase() === "image/jpg" ? "image/jpeg" : match[1].toLowerCase();
  if (!ALLOWED_MIMES.has(mimeType)) return null;
  const buffer = Buffer.from(match[2], "base64");
  if (buffer.length === 0 || buffer.length > MAX_RAW_FILE_BYTES) return null;
  return { mimeType, buffer };
}

export async function saveDataUrlToPublicUpload(
  input: {
    dataUrl: string;
    ownerUserId: string;
    purpose: Exclude<MediaPurpose, "provider_document">;
    originalName?: string;
  },
  executor?: SqlExecutor,
): Promise<{
  id: string;
  filename: string;
  url: string;
  originalBytes: number;
  storedBytes: number;
  mimeType: string;
} | null> {
  const parsed = parseBase64DataUrl(input.dataUrl);
  if (!parsed) return null;
  const ext = IMAGE_EXT_BY_MIME[parsed.mimeType];
  if (!ext) return null;

  const uniqueToken = crypto.randomUUID().replace(/-/g, "").slice(0, 16);
  const safePrefix = input.purpose.replace(/[^a-z0-9_-]/gi, "");
  const filename = `${safePrefix}-${uniqueToken}${ext}`;
  const uploadsDir = ensurePublicUploadsDir();
  const targetPath = resolveConfinedUploadPath(filename);
  if (!targetPath || !targetPath.startsWith(uploadsDir + path.sep)) {
    return null;
  }

  fs.writeFileSync(targetPath, parsed.buffer);

  const originalBytes = parsed.buffer.length;
  const gzipped = zlib.gzipSync(parsed.buffer, { level: 9 });
  const useGzip = gzipped.length < originalBytes;
  const finalBuffer = useGzip ? gzipped : parsed.buffer;
  const compression = useGzip ? "gzip" : "none";
  const storedBytes = finalBuffer.length;

  const id = `file-${uniqueToken}`;
  const now = new Date().toISOString();
  const runner = executor ?? db;
  await runner.execute(
    `INSERT INTO media_files (
      id, owner_user_id, purpose, access_scope, original_name, mime_type,
      original_bytes, stored_bytes, compression, content_base64, created_at
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [
      id,
      input.ownerUserId,
      input.purpose,
      "public",
      filename,
      parsed.mimeType,
      originalBytes,
      storedBytes,
      compression,
      finalBuffer.toString("base64"),
      now,
    ],
  );

  return {
    id,
    filename,
    url: `/uploads/${filename}`,
    originalBytes,
    storedBytes,
    mimeType: parsed.mimeType,
  };
}

export function collectEmbeddedPublicImages(): EmbeddedBackupImage[] {
  const uploadsDir = getPublicUploadsDir();
  if (!fs.existsSync(uploadsDir)) return [];

  const entries = fs.readdirSync(uploadsDir, { withFileTypes: true });
  const images: EmbeddedBackupImage[] = [];

  for (const entry of entries) {
    if (!entry.isFile() || entry.name.startsWith(".")) continue;
    const resolved = resolveConfinedUploadPath(entry.name);
    if (!resolved) continue;
    const ext = path.extname(entry.name).toLowerCase();
    const mimeType = MIME_BY_IMAGE_EXT[ext];
    if (!mimeType) continue;
    try {
      const buf = fs.readFileSync(resolved);
      if (buf.length === 0 || buf.length > MAX_RAW_FILE_BYTES) continue;
      images.push({
        path: `/uploads/${entry.name}`,
        filename: entry.name,
        mimeType,
        base64: buf.toString("base64"),
      });
    } catch {
      // Skip unreadable file
    }
  }

  return images;
}

export function restorePublicImageFromBase64(input: {
  filename?: string;
  path?: string;
  mimeType?: string;
  base64: string;
}): string | null {
  if (typeof input.base64 !== "string" || !input.base64.trim()) return null;

  let rawBase64 = input.base64.trim();
  let detectedMime = input.mimeType?.toLowerCase();
  if (rawBase64.startsWith("data:")) {
    const parsed = parseBase64DataUrl(rawBase64);
    if (!parsed || !IMAGE_EXT_BY_MIME[parsed.mimeType]) return null;
    rawBase64 = parsed.buffer.toString("base64");
    detectedMime = parsed.mimeType;
  }

  const candidateName =
    input.filename?.trim() ||
    (typeof input.path === "string" && input.path.startsWith("/uploads/")
      ? input.path.slice("/uploads/".length).trim()
      : "");

  const resolved = resolveConfinedUploadPath(candidateName);
  if (!resolved) return null;

  const ext = path.extname(candidateName).toLowerCase();
  const expectedMime = MIME_BY_IMAGE_EXT[ext];
  if (!expectedMime) return null;
  if (detectedMime && detectedMime !== "image/jpg" && !IMAGE_EXT_BY_MIME[detectedMime]) {
    return null;
  }

  const buffer = Buffer.from(rawBase64, "base64");
  if (buffer.length === 0 || buffer.length > MAX_RAW_FILE_BYTES) return null;

  ensurePublicUploadsDir();
  fs.writeFileSync(resolved, buffer);
  return `/uploads/${candidateName}`;
}

export async function saveDataUrlToMediaFile(
  input: {
    dataUrl: string;
    ownerUserId: string;
    purpose: MediaPurpose;
    accessScope: MediaAccessScope;
    originalName: string;
  },
  executor?: SqlExecutor,
): Promise<{ id: string; url: string; originalBytes: number; storedBytes: number; mimeType: string } | null> {
  const parsed = parseBase64DataUrl(input.dataUrl);
  if (!parsed) return null;

  const originalBytes = parsed.buffer.length;
  const gzipped = zlib.gzipSync(parsed.buffer, { level: 9 });
  const useGzip = gzipped.length < originalBytes;
  const finalBuffer = useGzip ? gzipped : parsed.buffer;
  const compression = useGzip ? "gzip" : "none";
  const storedBytes = finalBuffer.length;

  const id = `file-${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
  const now = new Date().toISOString();
  const cleanName = input.originalName.trim().slice(0, 200) || `${input.purpose}-${id}`;

  const runner = executor ?? db;
  await runner.execute(
    `INSERT INTO media_files (
      id, owner_user_id, purpose, access_scope, original_name, mime_type,
      original_bytes, stored_bytes, compression, content_base64, created_at
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [
      id,
      input.ownerUserId,
      input.purpose,
      input.accessScope,
      cleanName,
      parsed.mimeType,
      originalBytes,
      storedBytes,
      compression,
      finalBuffer.toString("base64"),
      now,
    ],
  );

  return {
    id,
    url: `/api/files/${id}`,
    originalBytes,
    storedBytes,
    mimeType: parsed.mimeType,
  };
}

export async function getMediaFileById(id: string): Promise<StoredMediaRecord | null> {
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) return null;
  const rows = await db.query<MediaRow>(
    `SELECT id, owner_user_id, purpose, access_scope, original_name, mime_type,
            original_bytes, stored_bytes, compression, content_base64, created_at
     FROM media_files WHERE id = $1`,
    [id],
  );
  const row = rows[0];
  if (!row) return null;

  const rawCompressed = Buffer.from(row.content_base64, "base64");
  const buffer = row.compression === "gzip" ? zlib.gunzipSync(rawCompressed) : rawCompressed;

  return {
    id: row.id,
    ownerUserId: row.owner_user_id,
    purpose: row.purpose,
    accessScope: row.access_scope,
    originalName: row.original_name,
    mimeType: row.mime_type,
    originalBytes: Number(row.original_bytes),
    storedBytes: Number(row.stored_bytes),
    buffer,
    createdAt: row.created_at,
  };
}

export async function listMediaFilesMetadata(
  limit = 100,
  offset = 0,
): Promise<MediaFileMetadata[]> {
  const safeLimit = Math.min(Math.max(Number(limit) || 100, 1), 500);
  const safeOffset = Math.max(Number(offset) || 0, 0);
  const rows = await db.query<Omit<MediaRow, "content_base64">>(
    `SELECT id, owner_user_id, purpose, access_scope, original_name, mime_type,
            original_bytes, stored_bytes, compression, created_at
     FROM media_files
     ORDER BY created_at DESC
     LIMIT $1 OFFSET $2`,
    [safeLimit, safeOffset],
  );
  return rows.map((row) => ({
    id: String(row.id),
    ownerUserId: String(row.owner_user_id),
    purpose: row.purpose,
    accessScope: row.access_scope,
    originalName: String(row.original_name),
    mimeType: String(row.mime_type),
    originalBytes: Number(row.original_bytes),
    storedBytes: Number(row.stored_bytes),
    compression: String(row.compression),
    createdAt: String(row.created_at),
  }));
}

export async function collectAllMediaRowsForBackup(
  includeRestricted: boolean,
): Promise<EmbeddedBackupMediaRow[]> {
  const rows = includeRestricted
    ? await db.query<MediaRow>(
        `SELECT id, owner_user_id, purpose, access_scope, original_name, mime_type,
                original_bytes, stored_bytes, compression, content_base64, created_at
         FROM media_files ORDER BY created_at DESC`,
      )
    : await db.query<MediaRow>(
        `SELECT id, owner_user_id, purpose, access_scope, original_name, mime_type,
                original_bytes, stored_bytes, compression, content_base64, created_at
         FROM media_files WHERE access_scope = 'public' ORDER BY created_at DESC`,
      );
  return rows.map((row) => ({
    id: String(row.id),
    ownerUserId: String(row.owner_user_id),
    purpose: row.purpose,
    accessScope: row.access_scope,
    originalName: String(row.original_name),
    mimeType: String(row.mime_type),
    originalBytes: Number(row.original_bytes),
    storedBytes: Number(row.stored_bytes),
    compression: String(row.compression),
    contentBase64: String(row.content_base64),
    createdAt: String(row.created_at),
  }));
}

