import { Hono } from 'hono';
import { z } from 'zod';
import { query } from '../lib/db.ts';
import {
  DEFAULT_BUCKET,
  createBucket,
  createSignedUrl,
  deleteFiles,
  listBuckets,
  listFiles,
  normalizeBucketName,
  sanitizeFileName,
  uploadFile,
} from '../lib/storage.ts';

const createBucketSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2)
    .max(63)
    .regex(/^[a-z0-9][a-z0-9_-]*$/, 'Solo minúsculas, números, - y _'),
  public: z.boolean().optional().default(true),
  fileSizeLimit: z.number().int().positive().nullable().optional(),
  allowedMimeTypes: z.array(z.string().min(1)).nullable().optional(),
});

const deleteFilesSchema = z.object({
  bucket: z.string().trim().min(1).optional(),
  paths: z.array(z.string().trim().min(1)).min(1),
});

const signedUrlSchema = z.object({
  bucket: z.string().trim().min(1).optional(),
  path: z.string().trim().min(1),
  expiresIn: z.number().int().min(10).max(604_800).optional().default(3600),
});

export const storageRoutes = new Hono();

storageRoutes.get('/buckets', async (c) => {
  const buckets = await listBuckets();
  return c.json({
    ok: true,
    defaultBucket: DEFAULT_BUCKET,
    count: buckets.length,
    buckets,
  });
});

storageRoutes.post('/buckets', async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = createBucketSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ ok: false, error: 'Payload inválido', details: parsed.error.flatten() }, 400);
  }

  const created = await createBucket(parsed.data.name, {
    public: parsed.data.public,
    fileSizeLimit: parsed.data.fileSizeLimit ?? null,
    allowedMimeTypes: parsed.data.allowedMimeTypes ?? null,
  });

  return c.json({ ok: true, bucket: created }, 201);
});

storageRoutes.get('/files', async (c) => {
  const bucket = normalizeBucketName(c.req.query('bucket') || DEFAULT_BUCKET);
  const folder = (c.req.query('folder') || '').trim();
  const limitRaw = Number(c.req.query('limit') || '100');
  const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 500) : 100;
  const source = c.req.query('source');

  if (source === 'db') {
    const cleanFolder = folder.replace(/^\/+|\/+$/g, '');
    const { rows } = cleanFolder
      ? await query(
          `SELECT * FROM uax.archivos_storage
           WHERE bucket = $1 AND folder = $2
           ORDER BY created_at DESC
           LIMIT $3`,
          [bucket, cleanFolder, limit],
        )
      : await query(
          `SELECT * FROM uax.archivos_storage
           WHERE bucket = $1
           ORDER BY created_at DESC
           LIMIT $2`,
          [bucket, limit],
        );

    return c.json({ ok: true, source: 'db', bucket, folder: cleanFolder, count: rows.length, files: rows });
  }

  const files = await listFiles(folder, bucket, limit);
  return c.json({ ok: true, source: 'storage', bucket, folder, count: files.length, files });
});

storageRoutes.post('/upload', async (c) => {
  const formData = await c.req.parseBody();
  const rawFile = formData['file'];

  if (!(rawFile instanceof File)) {
    return c.json({ ok: false, error: 'Debes adjuntar un archivo en el campo "file"' }, 400);
  }

  const bucketRaw = typeof formData['bucket'] === 'string' && formData['bucket'].trim()
    ? formData['bucket'].trim()
    : DEFAULT_BUCKET;
  const bucket = normalizeBucketName(bucketRaw);

  const folderRaw = typeof formData['folder'] === 'string' && formData['folder'].trim()
    ? formData['folder'].trim().replace(/^\/+|\/+$/g, '')
    : 'general';

  const customPath = typeof formData['customPath'] === 'string' ? formData['customPath'].trim().replace(/^\/+/, '') : '';
  const estudianteIdRaw = typeof formData['estudianteId'] === 'string' ? formData['estudianteId'].trim() : '';
  const upsert = formData['upsert'] === 'false' ? false : true;

  if (estudianteIdRaw && !z.string().uuid().safeParse(estudianteIdRaw).success) {
    return c.json({ ok: false, error: 'estudianteId debe ser un UUID válido' }, 400);
  }

  const storagePath = customPath || `${folderRaw}/${sanitizeFileName(rawFile.name)}`;
  const buffer = await rawFile.arrayBuffer();
  const mimeType = rawFile.type || 'application/octet-stream';

  const uploaded = await uploadFile({
    buffer,
    storagePath,
    contentType: mimeType,
    bucket,
    upsert,
  });

  const { rows } = await query(
    `INSERT INTO uax.archivos_storage
      (estudiante_id, bucket, storage_path, public_url, original_name, mime_type, size_bytes, folder)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (bucket, storage_path)
     DO UPDATE SET
       estudiante_id = COALESCE(EXCLUDED.estudiante_id, uax.archivos_storage.estudiante_id),
       public_url = EXCLUDED.public_url,
       original_name = EXCLUDED.original_name,
       mime_type = EXCLUDED.mime_type,
       size_bytes = EXCLUDED.size_bytes,
       folder = EXCLUDED.folder
     RETURNING id`,
    [
      estudianteIdRaw || null,
      uploaded.bucket,
      uploaded.path,
      uploaded.publicUrl,
      rawFile.name,
      uploaded.contentType,
      uploaded.sizeBytes,
      folderRaw,
    ],
  );

  return c.json(
    {
      ok: true,
      file: {
        id: rows[0]?.id ?? null,
        bucket: uploaded.bucket,
        path: uploaded.path,
        publicUrl: uploaded.publicUrl,
        mimeType: uploaded.contentType,
        sizeBytes: uploaded.sizeBytes,
        folder: folderRaw,
      },
    },
    201,
  );
});

storageRoutes.delete('/files', async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = deleteFilesSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ ok: false, error: 'Payload inválido', details: parsed.error.flatten() }, 400);
  }

  const bucket = normalizeBucketName(parsed.data.bucket || DEFAULT_BUCKET);
  const cleanPaths = parsed.data.paths.map((p) => p.replace(/^\/+/, ''));

  const deleted = await deleteFiles(cleanPaths, bucket);
  await query(
    `DELETE FROM uax.archivos_storage
     WHERE bucket = $1 AND storage_path = ANY($2::text[])`,
    [bucket, cleanPaths],
  );

  return c.json({ ok: true, bucket, deletedCount: cleanPaths.length, deleted });
});

storageRoutes.post('/signed-url', async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = signedUrlSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ ok: false, error: 'Payload inválido', details: parsed.error.flatten() }, 400);
  }

  const bucket = normalizeBucketName(parsed.data.bucket || DEFAULT_BUCKET);
  const signedUrl = await createSignedUrl(parsed.data.path, parsed.data.expiresIn, bucket);

  return c.json({ ok: true, bucket, path: parsed.data.path, expiresIn: parsed.data.expiresIn, signedUrl });
});
