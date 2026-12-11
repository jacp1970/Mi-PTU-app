import { Html5Qrcode } from 'html5-qrcode';

/**
 * Compresses an image file client-side using HTML Canvas so health cards
 * and PTU photos upload quickly and stay compact in memory.
 * PDF files are returned untouched.
 */
export async function compressFileIfImage(
  file: File,
  maxDimension = 1280,
  quality = 0.82,
): Promise<File> {
  const lowerName = (file.name || '').toLowerCase();
  const isPdf = file.type === 'application/pdf' || lowerName.endsWith('.pdf');
  const isImage =
    !isPdf &&
    ((file.type.startsWith('image/') && file.type !== 'image/gif') ||
      /\.(jpe?g|png|webp|heic|heif|bmp)$/i.test(lowerName));

  if (!isImage) {
    return file;
  }

  return new Promise((resolve) => {
    let settled = false;
    const img = new Image();
    const url = URL.createObjectURL(file);

    const finish = (result: File) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      URL.revokeObjectURL(url);
      resolve(result);
    };

    const timer = window.setTimeout(() => finish(file), 6000);

    img.onload = () => {
      let { width, height } = img;
      if (width > maxDimension || height > maxDimension) {
        if (width >= height) {
          height = Math.round((height * maxDimension) / width);
          width = maxDimension;
        } else {
          width = Math.round((width * maxDimension) / height);
          height = maxDimension;
        }
      }

      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        finish(file);
        return;
      }
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(img, 0, 0, width, height);

      canvas.toBlob(
        (blob) => {
          if (!blob) {
            finish(file);
            return;
          }
          const baseName = file.name.replace(/\.[^.]+$/, '') || 'documento';
          finish(new File([blob], `${baseName}.jpg`, { type: 'image/jpeg' }));
        },
        'image/jpeg',
        quality,
      );
    };

    img.onerror = () => finish(file);

    img.src = url;
  });
}

/**
 * Attempts to read a 1D/2D barcode directly from an image file in the browser
 * (Code128, Code39, EAN, etc.) as an instant local supplement to OCR extraction.
 */
export async function tryDetectBarcodeFromImageFile(file: File): Promise<string | null> {
  if (!file.type.startsWith('image/')) {
    return null;
  }

  // 1. Try native BarcodeDetector if supported by the mobile browser
  try {
    const BarcodeDetectorCtor = (
      window as unknown as {
        BarcodeDetector?: new (opts?: { formats?: string[] }) => {
          detect: (source: ImageBitmap) => Promise<Array<{ rawValue?: string }>>;
        };
      }
    ).BarcodeDetector;

    if (BarcodeDetectorCtor && typeof createImageBitmap === 'function') {
      const detector = new BarcodeDetectorCtor({
        formats: ['code_128', 'code_39', 'codabar', 'itf', 'ean_13', 'qr_code'],
      });
      const bitmap = await createImageBitmap(file);
      const results = await detector.detect(bitmap);
      if (results.length > 0 && results[0]?.rawValue) {
        const cleaned = results[0].rawValue.toUpperCase().replace(/[^A-Z0-9]/g, '');
        if (cleaned.length >= 6) return cleaned;
      }
    }
  } catch {
    // Fallback to html5-qrcode below
  }

  // 2. Try html5-qrcode file scan on a temporary offscreen container
  const tempId = `offscreen-bc-${Math.random().toString(36).slice(2, 9)}`;
  const tempDiv = document.createElement('div');
  tempDiv.id = tempId;
  tempDiv.className = 'hidden';
  document.body.appendChild(tempDiv);

  try {
    const scanner = new Html5Qrcode(tempId);
    const decoded = await scanner.scanFile(file, false);
    scanner.clear();
    const cleaned = String(decoded || '')
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '');
    return cleaned.length >= 6 ? cleaned : null;
  } catch {
    return null;
  } finally {
    tempDiv.remove();
  }
}
