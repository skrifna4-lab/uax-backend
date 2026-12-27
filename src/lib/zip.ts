// Zero-dependency streaming ZIP builder (STORE method + Data Descriptor + UTF-8 flag)
// Diseñado para bajo consumo de RAM/CPU: los PDFs, DOCX, PPTX, imágenes y ZIPs ya vienen comprimidos,
// por lo que streamear con STORE (método 0) evita recomprimir y mantiene la RAM en ~64 KB.

const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let j = 0; j < 8; j++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC32_TABLE[i] = c >>> 0;
}

export function crc32Update(crc: number, chunk: Uint8Array): number {
  let c = crc ^ 0xffffffff;
  for (let i = 0; i < chunk.byteLength; i++) {
    c = CRC32_TABLE[(c ^ chunk[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

export function crc32Bytes(data: Uint8Array): number {
  return crc32Update(0, data);
}

const UTF8_ENCODER = new TextEncoder();

export function sanitizeZipEntryPath(rawPath: string, fallback = 'archivo'): string {
  const cleaned = String(rawPath || '')
    .replace(/\\/g, '/')
    .split('/')
    .map((part) =>
      part
        .replace(/[\x00-\x1f\x7f<>:"|?*]/g, '_')
        .replace(/^\.+$/, '')
        .trim(),
    )
    .filter(Boolean)
    .slice(0, 6);

  if (cleaned.length === 0) return fallback;
  return cleaned.join('/').slice(0, 180);
}

export function deduplicateZipEntryName(name: string, used: Set<string>): string {
  const normalized = sanitizeZipEntryPath(name);
  const key = normalized.toLowerCase();
  if (!used.has(key)) {
    used.add(key);
    return normalized;
  }
  const slashIdx = normalized.lastIndexOf('/');
  const dir = slashIdx >= 0 ? normalized.slice(0, slashIdx + 1) : '';
  const base = slashIdx >= 0 ? normalized.slice(slashIdx + 1) : normalized;
  const dotIdx = base.lastIndexOf('.');
  const stem = dotIdx > 0 ? base.slice(0, dotIdx) : base;
  const ext = dotIdx > 0 ? base.slice(dotIdx) : '';

  for (let n = 2; n < 999; n++) {
    const candidate = `${dir}${stem} (${n})${ext}`;
    const cKey = candidate.toLowerCase();
    if (!used.has(cKey)) {
      used.add(cKey);
      return candidate;
    }
  }
  const fallback = `${dir}${stem}_${Date.now()}${ext}`;
  used.add(fallback.toLowerCase());
  return fallback;
}

function getDosDateTime(date = new Date()): { dosTime: number; dosDate: number } {
  const year = Math.max(1980, date.getFullYear());
  const dosTime =
    ((date.getHours() & 0x1f) << 11) |
    ((date.getMinutes() & 0x3f) << 5) |
    ((date.getSeconds() >> 1) & 0x1f);
  const dosDate =
    (((year - 1980) & 0x7f) << 9) |
    (((date.getMonth() + 1) & 0x0f) << 5) |
    (date.getDate() & 0x1f);
  return { dosTime, dosDate };
}

interface CentralEntry {
  nameBytes: Uint8Array;
  crc32: number;
  size: number;
  offset: number;
  dosTime: number;
  dosDate: number;
}

function makeLocalFileHeader(nameBytes: Uint8Array, dosTime: number, dosDate: number): Uint8Array {
  const buf = new ArrayBuffer(30 + nameBytes.byteLength);
  const v = new DataView(buf);
  v.setUint32(0, 0x04034b50, true); // Local file header signature
  v.setUint16(4, 20, true); // Version needed (2.0)
  v.setUint16(6, 0x0808, true); // GPBF: UTF-8 (0x0800) + Data Descriptor (0x0008)
  v.setUint16(8, 0, true); // Compression: STORE (0)
  v.setUint16(10, dosTime, true);
  v.setUint16(12, dosDate, true);
  v.setUint32(14, 0, true); // CRC-32 (en data descriptor)
  v.setUint32(18, 0, true); // Compressed size
  v.setUint32(22, 0, true); // Uncompressed size
  v.setUint16(26, nameBytes.byteLength, true);
  v.setUint16(28, 0, true); // Extra field length
  new Uint8Array(buf, 30).set(nameBytes);
  return new Uint8Array(buf);
}

function makeDataDescriptor(crc32: number, size: number): Uint8Array {
  const buf = new ArrayBuffer(16);
  const v = new DataView(buf);
  v.setUint32(0, 0x08074b50, true);
  v.setUint32(4, crc32 >>> 0, true);
  v.setUint32(8, size >>> 0, true);
  v.setUint32(12, size >>> 0, true);
  return new Uint8Array(buf);
}

function makeCentralHeader(entry: CentralEntry): Uint8Array {
  const buf = new ArrayBuffer(46 + entry.nameBytes.byteLength);
  const v = new DataView(buf);
  v.setUint32(0, 0x02014b50, true); // Central directory signature
  v.setUint16(4, 20, true); // Version made by
  v.setUint16(6, 20, true); // Version needed
  v.setUint16(8, 0x0808, true); // GPBF: UTF-8 + Data Descriptor
  v.setUint16(10, 0, true); // STORE
  v.setUint16(12, entry.dosTime, true);
  v.setUint16(14, entry.dosDate, true);
  v.setUint32(16, entry.crc32 >>> 0, true);
  v.setUint32(20, entry.size >>> 0, true);
  v.setUint32(24, entry.size >>> 0, true);
  v.setUint16(28, entry.nameBytes.byteLength, true);
  v.setUint16(30, 0, true); // Extra length
  v.setUint16(32, 0, true); // Comment length
  v.setUint16(34, 0, true); // Disk number start
  v.setUint16(36, 0, true); // Internal attrs
  v.setUint32(38, 0, true); // External attrs
  v.setUint32(42, entry.offset >>> 0, true);
  new Uint8Array(buf, 46).set(entry.nameBytes);
  return new Uint8Array(buf);
}

function makeEndOfCentralDirectory(
  count: number,
  centralSize: number,
  centralOffset: number,
): Uint8Array {
  const buf = new ArrayBuffer(22);
  const v = new DataView(buf);
  v.setUint32(0, 0x06054b50, true);
  v.setUint16(4, 0, true);
  v.setUint16(6, 0, true);
  v.setUint16(8, count, true);
  v.setUint16(10, count, true);
  v.setUint32(12, centralSize >>> 0, true);
  v.setUint32(16, centralOffset >>> 0, true);
  v.setUint16(20, 0, true);
  return new Uint8Array(buf);
}

export interface StreamingZipSource {
  name: string;
  openStream: () => Promise<ReadableStream<Uint8Array>>;
}

export function createStreamingZip(
  sources: StreamingZipSource[],
  options?: { maxTotalBytes?: number },
): ReadableStream<Uint8Array> {
  const maxTotalBytes = options?.maxTotalBytes ?? 150 * 1024 * 1024;
  const usedNames = new Set<string>();
  const centralEntries: CentralEntry[] = [];
  const errors: string[] = [];

  return new ReadableStream<Uint8Array>({
    async start(controller) {
      let offset = 0;
      let totalFileBytes = 0;
      const { dosTime, dosDate } = getDosDateTime(new Date());

      const emitBytes = (bytes: Uint8Array) => {
        controller.enqueue(bytes);
        offset += bytes.byteLength;
      };

      const writeSingleEntryFromStream = async (
        entryName: string,
        stream: ReadableStream<Uint8Array>,
      ) => {
        const finalName = deduplicateZipEntryName(entryName, usedNames);
        const nameBytes = UTF8_ENCODER.encode(finalName);
        const localOffset = offset;
        emitBytes(makeLocalFileHeader(nameBytes, dosTime, dosDate));

        let crc = 0;
        let size = 0;
        const reader = stream.getReader();
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!value || value.byteLength === 0) continue;
            if (totalFileBytes + value.byteLength > maxTotalBytes) {
              await reader.cancel();
              errors.push(`Se omitió el resto de "${finalName}" por exceder límite de tamaño ZIP.`);
              break;
            }
            crc = crc32Update(crc, value);
            size += value.byteLength;
            totalFileBytes += value.byteLength;
            emitBytes(value);
          }
        } finally {
          try {
            reader.releaseLock();
          } catch {}
        }

        emitBytes(makeDataDescriptor(crc, size));
        centralEntries.push({
          nameBytes,
          crc32: crc,
          size,
          offset: localOffset,
          dosTime,
          dosDate,
        });
      };

      try {
        for (const src of sources) {
          if (totalFileBytes >= maxTotalBytes) {
            errors.push(`Omitido "${src.name}": el ZIP alcanzó el límite máximo permitido.`);
            continue;
          }
          try {
            const stream = await src.openStream();
            await writeSingleEntryFromStream(src.name, stream);
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            errors.push(`No se pudo descargar "${src.name}": ${msg}`);
          }
        }

        if (errors.length > 0) {
          const reportText = [
            'REPORTE DE DESCARGA UAX',
            '=======================',
            'Algunos archivos no pudieron incluirse en el paquete:',
            '',
            ...errors.map((e) => `- ${e}`),
            '',
          ].join('\n');
          const reportBytes = UTF8_ENCODER.encode(reportText);
          const reportStream = new ReadableStream<Uint8Array>({
            start(c2) {
              c2.enqueue(reportBytes);
              c2.close();
            },
          });
          await writeSingleEntryFromStream('ERRORES_DESCARGA.txt', reportStream);
        }

        const centralStart = offset;
        let centralSize = 0;
        for (const entry of centralEntries) {
          const hdr = makeCentralHeader(entry);
          emitBytes(hdr);
          centralSize += hdr.byteLength;
        }
        emitBytes(makeEndOfCentralDirectory(centralEntries.length, centralSize, centralStart));
        controller.close();
      } catch (err) {
        controller.error(err);
      }
    },
  });
}

export async function buildZipBufferFromEntries(
  entries: Array<{ name: string; data: Uint8Array }>,
): Promise<Uint8Array> {
  const sources: StreamingZipSource[] = entries.map((e) => ({
    name: e.name,
    openStream: async () =>
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(e.data);
          controller.close();
        },
      }),
  }));
  const stream = createStreamingZip(sources);
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = stream.getReader();
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      total += value.byteLength;
    }
  }
  const out = new Uint8Array(total);
  let pos = 0;
  for (const ch of chunks) {
    out.set(ch, pos);
    pos += ch.byteLength;
  }
  return out;
}
