import { replaceExt } from './download.ts';
import type { ConvertResult, ProgressFn } from './types';

// Raster re-encode via canvas: JPEG<->PNG, WebP->PNG, etc.
// Animated inputs flatten to frame 1 (createImageBitmap draws the poster
// frame); JPEG output flattens alpha onto white. EXIF orientation is
// honored by createImageBitmap on current Chrome/Firefox/Safari.
export async function convertImage(
  file: File,
  format: 'png' | 'jpeg',
  quality: number,
  _onProgress: ProgressFn,
): Promise<ConvertResult> {
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas is not available in this browser');
    if (format === 'jpeg') {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
    ctx.drawImage(bitmap, 0, 0);
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, `image/${format}`, quality),
    );
    if (!blob) throw new Error('Image encoding failed');
    return { blob, filename: replaceExt(file.name, format === 'jpeg' ? 'jpg' : 'png') };
  } finally {
    bitmap.close();
  }
}
