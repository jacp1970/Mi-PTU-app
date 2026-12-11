import {
  prepareZXingModule,
  readBarcodes,
  type ReaderOptions,
  type ReadResult,
} from 'zxing-wasm/reader';
import zxingReaderWasmUrl from 'zxing-wasm/reader/zxing_reader.wasm?url';

let zxingConfigured = false;
let zxingReadyPromise: Promise<unknown> | null = null;

const ZXING_BASE_OPTIONS: ReaderOptions = {
  formats: [
    'DataMatrix',
    'QRCode',
    'EAN13',
    'EAN8',
    'Code128',
    'Code39',
    'UPCA',
    'UPCE',
    'ITF',
  ],
  tryHarder: true,
  tryRotate: true,
  tryInvert: true,
  tryDownscale: true,
  textMode: 'HRI',
  maxNumberOfSymbols: 3,
};

const NATIVE_FORMATS = [
  'data_matrix',
  'qr_code',
  'ean_13',
  'ean_8',
  'code_128',
  'code_39',
  'upc_a',
  'upc_e',
  'itf',
];

interface NativeBarcodeDetector {
  detect: (source: CanvasImageSource | ImageBitmap) => Promise<Array<{ rawValue?: string }>>;
}

let cachedNativeDetector: NativeBarcodeDetector | null | undefined;

function getNativeBarcodeDetector(): NativeBarcodeDetector | null {
  if (cachedNativeDetector !== undefined) return cachedNativeDetector;
  try {
    const Ctor = (
      window as unknown as {
        BarcodeDetector?: new (opts?: { formats?: string[] }) => NativeBarcodeDetector;
      }
    ).BarcodeDetector;
    if (!Ctor) {
      cachedNativeDetector = null;
      return null;
    }
    cachedNativeDetector = new Ctor({ formats: NATIVE_FORMATS });
    return cachedNativeDetector;
  } catch {
    cachedNativeDetector = null;
    return null;
  }
}

export function warmUpBarcodeDecoder(): Promise<void> {
  if (!zxingConfigured) {
    zxingConfigured = true;
    zxingReadyPromise = prepareZXingModule({
      overrides: {
        locateFile: (filePath: string, prefix: string) => {
          if (filePath.endsWith('.wasm')) {
            return zxingReaderWasmUrl;
          }
          return prefix + filePath;
        },
      },
      fireImmediately: true,
    });
  }
  return Promise.resolve(zxingReadyPromise).then(() => undefined);
}

/**
 * Picks the best medication code when multiple symbols appear in one frame
 * (e.g. prefers GS1 DataMatrix with expiry/batch or Spanish 847000 EAN-13).
 */
function pickBestResult(results: ReadResult[]): string | null {
  const valid = results.filter((r) => r.isValid && r.text && r.text.trim().length > 0);
  if (valid.length === 0) return null;

  const scored = valid.map((r) => {
    const text = r.text.trim();
    let score = 1;
    if (r.format === 'DataMatrix') score += 10;
    if (text.includes('(01)') || text.includes('847000') || text.includes('(712)')) score += 8;
    if (r.format === 'EAN13') score += 5;
    if (r.format === 'QRCode') score += 4;
    return { text, score };
  });

  scored.sort((a, b) => b.score - a.score);
  return scored[0]?.text ?? null;
}

function drawCroppedRegion(
  source: CanvasImageSource,
  srcWidth: number,
  srcHeight: number,
  cropFraction: number,
  maxEdge: number,
  canvas: HTMLCanvasElement,
  enhanceContrast = false,
): ImageData | null {
  const cropW = Math.max(1, Math.round(srcWidth * cropFraction));
  const cropH = Math.max(1, Math.round(srcHeight * cropFraction));
  const sx = Math.round((srcWidth - cropW) / 2);
  const sy = Math.round((srcHeight - cropH) / 2);

  const scale = Math.min(1, maxEdge / Math.max(cropW, cropH));
  const targetW = Math.max(1, Math.round(cropW * scale));
  const targetH = Math.max(1, Math.round(cropH * scale));

  canvas.width = targetW;
  canvas.height = targetH;

  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, sx, sy, cropW, cropH, 0, 0, targetW, targetH);

  const imageData = ctx.getImageData(0, 0, targetW, targetH);

  if (enhanceContrast) {
    const d = imageData.data;
    // Grayscale + moderate S-curve contrast boost for glossy / low-contrast medicine boxes
    for (let i = 0; i < d.length; i += 4) {
      const gray = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      const boosted = Math.max(0, Math.min(255, (gray - 128) * 1.65 + 128));
      d[i] = boosted;
      d[i + 1] = boosted;
      d[i + 2] = boosted;
    }
    ctx.putImageData(imageData, 0, 0);
  }

  return imageData;
}

async function decodeWithZxing(
  imageData: ImageData,
  extraOptions?: Partial<ReaderOptions>,
): Promise<string | null> {
  try {
    await warmUpBarcodeDecoder();
    const results = await readBarcodes(imageData, {
      ...ZXING_BASE_OPTIONS,
      ...extraOptions,
    });
    return pickBestResult(results);
  } catch {
    return null;
  }
}

async function decodeWithNative(source: CanvasImageSource | ImageBitmap): Promise<string | null> {
  const detector = getNativeBarcodeDetector();
  if (!detector) return null;
  try {
    const results = await detector.detect(source);
    for (const item of results) {
      const raw = item.rawValue?.trim();
      if (raw) return raw;
    }
  } catch {
    // Ignore native detector errors
  }
  return null;
}

/**
 * Decodes a single live video frame.
 * Alternates between full-frame and high-resolution center crop so both wide EAN-13
 * barcodes and tiny 8mm Spanish GS1 DataMatrix codes are captured reliably.
 */
export async function decodeVideoFrame(
  video: HTMLVideoElement,
  canvas: HTMLCanvasElement,
  frameIndex: number,
): Promise<string | null> {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh) return null;

  // 1. Try hardware BarcodeDetector directly on the video element when available (Android Chrome)
  const nativeDirect = await decodeWithNative(video);
  if (nativeDirect) return nativeDirect;

  // 2. Alternate passes:
  //    - Even frames: full frame (up to 1280px) -> catches wide EAN-13 & QR anywhere
  //    - Odd frames: center 62% crop (native resolution up to 1100px) -> catches tiny DataMatrix
  const useCenterCrop = frameIndex % 2 === 1;
  const imageData = drawCroppedRegion(
    video,
    vw,
    vh,
    useCenterCrop ? 0.62 : 1.0,
    useCenterCrop ? 1100 : 1280,
    canvas,
    false,
  );
  if (!imageData) return null;

  return decodeWithZxing(imageData, {
    tryDenoise: useCenterCrop,
  });
}

async function loadImageForCanvas(
  file: File,
): Promise<{ source: CanvasImageSource; width: number; height: number; cleanup: () => void }> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        cleanup: () => bitmap.close(),
      };
    } catch {
      try {
        const bitmap = await createImageBitmap(file);
        return {
          source: bitmap,
          width: bitmap.width,
          height: bitmap.height,
          cleanup: () => bitmap.close(),
        };
      } catch {
        // Fallback to HTMLImageElement below
      }
    }
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('No se pudo cargar la imagen.'));
      el.src = objectUrl;
    });
    return {
      source: img,
      width: img.naturalWidth || img.width,
      height: img.naturalHeight || img.height,
      cleanup: () => URL.revokeObjectURL(objectUrl),
    };
  } catch (err) {
    URL.revokeObjectURL(objectUrl);
    throw err;
  }
}

/**
 * Multi-pass barcode/QR/DataMatrix decoder for uploaded or captured photos.
 * Handles high-res 12MP iPhone/Android photos, tiny DataMatrix symbols, and glossy cartons.
 */
export async function decodeBarcodeFromFile(file: File): Promise<string | null> {
  await warmUpBarcodeDecoder();

  // Pass 0: Try ZXing-WASM directly on the raw file Blob (fast C++ image decode)
  try {
    const directResults = await readBarcodes(file, {
      ...ZXING_BASE_OPTIONS,
      tryDenoise: true,
    });
    const directBest = pickBestResult(directResults);
    if (directBest) return directBest;
  } catch {
    // Continue to canvas-based multi-pass decoding
  }

  const loaded = await loadImageForCanvas(file);
  const canvas = document.createElement('canvas');

  try {
    // Pass 1: Native BarcodeDetector on full image (when available)
    const nativeHit = await decodeWithNative(loaded.source);
    if (nativeHit) return nativeHit;

    // Pass 2: Full image cleanly downscaled to max 1600px -> ZXing-WASM
    const fullData = drawCroppedRegion(loaded.source, loaded.width, loaded.height, 1.0, 1600, canvas, false);
    if (fullData) {
      const hit = await decodeWithZxing(fullData, { tryDenoise: true });
      if (hit) return hit;
    }

    // Pass 3: Center 60% crop at native resolution -> rescues tiny DataMatrix/EAN on large box photos
    const centerData = drawCroppedRegion(loaded.source, loaded.width, loaded.height, 0.6, 1500, canvas, false);
    if (centerData) {
      const hit = await decodeWithZxing(centerData, { tryDenoise: true });
      if (hit) return hit;
    }

    // Pass 4: High-contrast grayscale full + center crop with GlobalHistogram binarizer
    const contrastFull = drawCroppedRegion(loaded.source, loaded.width, loaded.height, 1.0, 1400, canvas, true);
    if (contrastFull) {
      const hit = await decodeWithZxing(contrastFull, {
        binarizer: 'GlobalHistogram',
        tryDenoise: true,
      });
      if (hit) return hit;
    }

    const contrastCenter = drawCroppedRegion(loaded.source, loaded.width, loaded.height, 0.55, 1400, canvas, true);
    if (contrastCenter) {
      const hit = await decodeWithZxing(contrastCenter, {
        binarizer: 'GlobalHistogram',
        tryDenoise: true,
      });
      if (hit) return hit;
    }

    return null;
  } finally {
    loaded.cleanup();
    canvas.width = 0;
    canvas.height = 0;
  }
}
