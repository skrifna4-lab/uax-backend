import { randomUUID } from 'node:crypto';
import { SUPABASE_STORAGE_PUBLIC_BASE, env } from '../config/env.ts';
import { supabaseAdmin } from './supabase.ts';

export const DEFAULT_BUCKET = env.SUPABASE_STORAGE_BUCKET;
const BUCKET_NAME_REGEX = /^[a-z0-9][a-z0-9_-]{1,61}[a-z0-9]?$/;

export interface CreateBucketOptions {
  public?: boolean;
  fileSizeLimit?: number | string | null;
  allowedMimeTypes?: string[] | null;
}

export interface UploadFileInput {
  buffer: Uint8Array | ArrayBuffer | Buffer;
  storagePath: string;
  contentType: string;
  bucket?: string;
  upsert?: boolean;
  cacheControl?: string;
}

export interface UploadedFileResult {
  bucket: string;
  path: string;
  publicUrl: string;
  sizeBytes: number;
  contentType: string;
}

export function normalizeBucketName(name: string): string {
  const normalized = name.trim().toLowerCase();
  if (!BUCKET_NAME_REGEX.test(normalized)) {
    throw new Error(
      `Nombre de bucket inválido "${name}". Usa solo minúsculas, números, guiones (-) o guiones bajos (_).`,
    );
  }
  return normalized;
}

export function buildPublicUrl(storagePath: string, bucket = DEFAULT_BUCKET): string {
  const cleanBucket = normalizeBucketName(bucket);
  const cleanPath = storagePath.replace(/^\/+/, '');
  return `${SUPABASE_STORAGE_PUBLIC_BASE}/${cleanBucket}/${cleanPath}`;
}

export function sanitizeFileName(name: string): string {
  const trimmed = name.trim() || 'archivo';
  const lastDot = trimmed.lastIndexOf('.');
  const rawBase = lastDot > 0 ? trimmed.slice(0, lastDot) : trimmed;
  const rawExt = lastDot > 0 ? trimmed.slice(lastDot) : '';

  const safeBase = rawBase
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase()
    .slice(0, 60) || 'archivo';

  const safeExt = rawExt.replace(/[^a-zA-Z0-9.]/g, '').toLowerCase().slice(0, 12);
  const shortId = randomUUID().slice(0, 8);
  return `${Date.now()}-${shortId}-${safeBase}${safeExt}`;
}

export async function listBuckets() {
  const { data, error } = await supabaseAdmin.storage.listBuckets();
  if (error) throw new Error(`Error listando buckets: ${error.message}`);
  return data ?? [];
}

export async function createBucket(name: string, options: CreateBucketOptions = {}) {
  const cleanName = normalizeBucketName(name);
  const { data, error } = await supabaseAdmin.storage.createBucket(cleanName, {
    public: options.public ?? true,
    fileSizeLimit: options.fileSizeLimit ?? 52_428_800,
    allowedMimeTypes: options.allowedMimeTypes ?? undefined,
  });
  if (error) throw new Error(`Error creando bucket "${cleanName}": ${error.message}`);
  return data;
}

export async function ensureBucket(
  name = DEFAULT_BUCKET,
  options: CreateBucketOptions = { public: true, fileSizeLimit: 52_428_800, allowedMimeTypes: null },
) {
  const cleanName = normalizeBucketName(name);
  const buckets = await listBuckets();
  const existing = buckets.find((b) => b.id === cleanName || b.name === cleanName);
  if (existing) {
    return { created: false, bucket: existing };
  }

  await createBucket(cleanName, options);
  const refreshed = await listBuckets();
  const createdBucket = refreshed.find((b) => b.id === cleanName || b.name === cleanName);
  return { created: true, bucket: createdBucket ?? { id: cleanName, name: cleanName, public: options.public ?? true } };
}

export async function uploadFile(input: UploadFileInput): Promise<UploadedFileResult> {
  const bucket = normalizeBucketName(input.bucket ?? DEFAULT_BUCKET);
  const cleanPath = input.storagePath.replace(/^\/+/, '');
  const bytes =
    input.buffer instanceof ArrayBuffer
      ? new Uint8Array(input.buffer)
      : input.buffer instanceof Uint8Array
        ? input.buffer
        : new Uint8Array(input.buffer);

  const { error } = await supabaseAdmin.storage.from(bucket).upload(cleanPath, bytes, {
    contentType: input.contentType || 'application/octet-stream',
    cacheControl: input.cacheControl ?? '31536000',
    upsert: input.upsert ?? true,
  });

  if (error) {
    throw new Error(`Error subiendo archivo a "${bucket}/${cleanPath}": ${error.message}`);
  }

  return {
    bucket,
    path: cleanPath,
    publicUrl: buildPublicUrl(cleanPath, bucket),
    sizeBytes: bytes.byteLength,
    contentType: input.contentType || 'application/octet-stream',
  };
}

export async function listFiles(folder = '', bucket = DEFAULT_BUCKET, limit = 100) {
  const cleanBucket = normalizeBucketName(bucket);
  const cleanFolder = folder.replace(/^\/+|\/+$/g, '');
  const { data, error } = await supabaseAdmin.storage.from(cleanBucket).list(cleanFolder, {
    limit,
    sortBy: { column: 'created_at', order: 'desc' },
  });
  if (error) {
    throw new Error(`Error listando archivos en "${cleanBucket}/${cleanFolder}": ${error.message}`);
  }
  return (data ?? []).map((item) => {
    const fullPath = cleanFolder ? `${cleanFolder}/${item.name}` : item.name;
    const isFolder = item.id === null;
    return {
      ...item,
      path: fullPath,
      isFolder,
      publicUrl: isFolder ? null : buildPublicUrl(fullPath, cleanBucket),
    };
  });
}

export async function deleteFiles(paths: string[], bucket = DEFAULT_BUCKET) {
  const cleanBucket = normalizeBucketName(bucket);
  const cleanPaths = paths.map((p) => p.replace(/^\/+/, '')).filter(Boolean);
  if (cleanPaths.length === 0) return [];

  const { data, error } = await supabaseAdmin.storage.from(cleanBucket).remove(cleanPaths);
  if (error) {
    throw new Error(`Error eliminando archivos en "${cleanBucket}": ${error.message}`);
  }
  return data ?? [];
}

export async function createSignedUrl(
  storagePath: string,
  expiresInSeconds = 3600,
  bucket = DEFAULT_BUCKET,
) {
  const cleanBucket = normalizeBucketName(bucket);
  const cleanPath = storagePath.replace(/^\/+/, '');
  const { data, error } = await supabaseAdmin.storage
    .from(cleanBucket)
    .createSignedUrl(cleanPath, expiresInSeconds);

  if (error || !data) {
    throw new Error(`Error generando URL firmada: ${error?.message ?? 'sin respuesta'}`);
  }
  return data.signedUrl;
}
