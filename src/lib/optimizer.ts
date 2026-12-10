import sharp from 'sharp';

export interface OptimizedImageResult {
  buffer: Buffer;
  contentType: 'image/webp';
  ext: 'webp';
  originalBytes: number;
  optimizedBytes: number;
  savedBytes: number;
  savingsPercent: number;
  width: number | null;
  height: number | null;
}

export const optimizerStats = {
  imagesProcessed: 0,
  totalOriginalBytes: 0,
  totalOptimizedBytes: 0,
  totalSavedBytes: 0,
  get averageSavingsPercent(): number {
    if (this.totalOriginalBytes <= 0) return 0;
    return Number(((this.totalSavedBytes / this.totalOriginalBytes) * 100).toFixed(1));
  },
  snapshot() {
    return {
      imagesProcessed: this.imagesProcessed,
      totalOriginalBytes: this.totalOriginalBytes,
      totalOptimizedBytes: this.totalOptimizedBytes,
      totalSavedBytes: this.totalSavedBytes,
      averageSavingsPercent: this.averageSavingsPercent,
    };
  },
};

export async function optimizePhotoToWebp(
  inputBuffer: Buffer,
  maxDimension = 512,
  quality = 82,
): Promise<OptimizedImageResult> {
  const originalBytes = inputBuffer.byteLength;
  const { data, info } = await sharp(inputBuffer)
    .rotate()
    .resize(maxDimension, maxDimension, { fit: 'inside', withoutEnlargement: true })
    .webp({ quality, effort: 5 })
    .toBuffer({ resolveWithObject: true });

  const optimizedBytes = data.byteLength;
  const savedBytes = originalBytes - optimizedBytes;
  const savingsPercent =
    originalBytes > 0 ? Number(((savedBytes / originalBytes) * 100).toFixed(1)) : 0;

  optimizerStats.imagesProcessed++;
  optimizerStats.totalOriginalBytes += originalBytes;
  optimizerStats.totalOptimizedBytes += optimizedBytes;
  optimizerStats.totalSavedBytes += savedBytes;

  return {
    buffer: data,
    contentType: 'image/webp',
    ext: 'webp',
    originalBytes,
    optimizedBytes,
    savedBytes,
    savingsPercent,
    width: info.width || null,
    height: info.height || null,
  };
}

export async function optimizeAvatarImage(inputBuffer: Buffer): Promise<OptimizedImageResult> {
  return optimizePhotoToWebp(inputBuffer, 512, 82);
}
