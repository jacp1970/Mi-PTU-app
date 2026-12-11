import React, { useEffect, useId, useRef, useState } from 'react';
import { Html5Qrcode, Html5QrcodeSupportedFormats } from 'html5-qrcode';
import { ArrowLeft, Camera, ImageUp, Keyboard, Loader2, Search } from 'lucide-react';
import { parseMedicationBarcode, type ParsedMedicationCode } from '../lib/barcodeParser';
import { authFetch } from '../lib/supabase';
import type { CimaMedication } from '../types/ptu';

export interface ScanResultPayload {
  parsed: ParsedMedicationCode;
  cima: CimaMedication | null;
}

interface BarcodeScannerModalProps {
  title?: string;
  subtitle?: string;
  lookupCima?: boolean;
  onResult: (payload: ScanResultPayload) => void;
  onClose: () => void;
}

const SUPPORTED_FORMATS = [
  Html5QrcodeSupportedFormats.QR_CODE,
  Html5QrcodeSupportedFormats.DATA_MATRIX,
  Html5QrcodeSupportedFormats.EAN_13,
  Html5QrcodeSupportedFormats.EAN_8,
  Html5QrcodeSupportedFormats.CODE_128,
  Html5QrcodeSupportedFormats.CODE_39,
  Html5QrcodeSupportedFormats.UPC_A,
  Html5QrcodeSupportedFormats.UPC_E,
  Html5QrcodeSupportedFormats.ITF,
];

async function tryNativeBarcodeDetect(file: File): Promise<string | null> {
  try {
    const BarcodeDetectorCtor = (
      window as unknown as {
        BarcodeDetector?: new (opts?: { formats?: string[] }) => {
          detect: (source: ImageBitmap) => Promise<Array<{ rawValue?: string }>>;
        };
      }
    ).BarcodeDetector;

    if (!BarcodeDetectorCtor || typeof createImageBitmap !== 'function') return null;

    const detector = new BarcodeDetectorCtor({
      formats: [
        'qr_code',
        'data_matrix',
        'ean_13',
        'ean_8',
        'code_128',
        'code_39',
        'upc_a',
        'upc_e',
        'itf',
      ],
    });
    const bitmap = await createImageBitmap(file);
    const results = await detector.detect(bitmap);
    const raw = results[0]?.rawValue?.trim();
    return raw || null;
  } catch {
    return null;
  }
}

export const BarcodeScannerModal: React.FC<BarcodeScannerModalProps> = ({
  title = 'Escanear QR o código de barras',
  subtitle = 'Apunta al código de barras (EAN-13), QR o DataMatrix de la caja',
  lookupCima = true,
  onResult,
  onClose,
}) => {
  const reactId = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const readerElementId = `mi-ptu-qr-reader-${reactId}`;
  const fileReaderElementId = `mi-ptu-qr-file-reader-${reactId}`;

  const scannerRef = useRef<Html5Qrcode | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const handledRef = useRef(false);

  const [cameraError, setCameraError] = useState<string | null>(null);
  const [cameraActive, setCameraActive] = useState(false);
  const [manualInput, setManualInput] = useState('');
  const [loadingCima, setLoadingCima] = useState(false);
  const [scanningFile, setScanningFile] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const stopCamera = async () => {
    const inst = scannerRef.current;
    if (inst) {
      scannerRef.current = null;
      try {
        if (inst.isScanning) {
          await inst.stop();
        }
        inst.clear();
      } catch {
        // Ignore cleanup errors
      }
    }
    setCameraActive(false);
  };

  const processCode = async (rawCode: string) => {
    const trimmed = rawCode.trim();
    if (!trimmed) {
      handledRef.current = false;
      return;
    }

    setScanError(null);

    try {
      await stopCamera();
      const parsed = parseMedicationBarcode(trimmed);
      let cima: CimaMedication | null = null;

      if (lookupCima && parsed.cnCode) {
        setLoadingCima(true);
        setStatusMessage(`Consultando CN ${parsed.cnCode} en CIMA (AEMPS)...`);
        try {
          const res = await authFetch(`/api/cima/${parsed.cnCode}`);
          if (res.ok) {
            const data = (await res.json()) as { medication?: CimaMedication };
            cima = data.medication ?? null;
          }
        } catch {
          // Proceed with parsed barcode even if CIMA is unreachable
        } finally {
          setLoadingCima(false);
        }
      }

      onResult({ parsed, cima });
    } catch {
      handledRef.current = false;
      setLoadingCima(false);
    }
  };

  useEffect(() => {
    let mounted = true;

    const startCamera = async () => {
      let html5QrCode: Html5Qrcode | null = null;
      try {
        html5QrCode = new Html5Qrcode(readerElementId, {
          formatsToSupport: SUPPORTED_FORMATS,
          verbose: false,
        });
        scannerRef.current = html5QrCode;

        await html5QrCode.start(
          { facingMode: 'environment' },
          {
            fps: 12,
            qrbox: { width: 230, height: 170 },
          },
          (decodedText) => {
            if (handledRef.current || !mounted) return;
            handledRef.current = true;
            void processCode(decodedText);
          },
          () => {
            // Frame without code
          },
        );

        if (!mounted) {
          try {
            if (html5QrCode.isScanning) {
              await html5QrCode.stop();
            }
            html5QrCode.clear();
          } catch {
            // Ignore cleanup errors
          }
          scannerRef.current = null;
          return;
        }

        setCameraActive(true);
        setCameraError(null);
      } catch {
        if (mounted) {
          setCameraError(
            'No se pudo abrir la cámara en directo. Puedes subir una foto del código o escribir el Código Nacional abajo.',
          );
        }
      }
    };

    void startCamera();

    return () => {
      mounted = false;
      void stopCamera();
    };
  }, [readerElementId]);

  const handleImageFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setScanningFile(true);
    setScanError(null);

    try {
      // 1. Try native BarcodeDetector first (very fast and accurate on mobile Safari/Chrome)
      let decoded = await tryNativeBarcodeDetect(file);

      // 2. Fallback to html5-qrcode file scan
      if (!decoded) {
        const fileScanner = new Html5Qrcode(fileReaderElementId, {
          formatsToSupport: SUPPORTED_FORMATS,
          verbose: false,
        });
        try {
          decoded = await fileScanner.scanFile(file, false);
        } finally {
          try {
            fileScanner.clear();
          } catch {
            // Ignore cleanup errors
          }
        }
      }

      if (decoded && decoded.trim()) {
        handledRef.current = true;
        await processCode(decoded);
      } else {
        setScanError(
          'No se detectó ningún código QR, DataMatrix ni código de barras en la foto. Prueba a acercar más la cámara.',
        );
      }
    } catch {
      setScanError(
        'No se pudo leer ningún código QR, DataMatrix ni código de barras en esa imagen. Prueba con una foto más enfocada o escribe el código abajo.',
      );
    } finally {
      setScanningFile(false);
    }
  };

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualInput.trim()) return;
    handledRef.current = true;
    void processCode(manualInput);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/50">
      <div className="w-full max-w-[430px] rounded-t-3xl bg-white border-t border-[#E2E8F0] max-h-[92dvh] flex flex-col overflow-hidden pb-safe">
        <div className="w-10 h-1.5 bg-[#E2E8F0] rounded-full mx-auto mt-3 shrink-0" />

        <div className="flex items-center justify-between px-4 py-2 border-b border-[#E2E8F0] shrink-0">
          <button
            type="button"
            onClick={() => {
              void stopCamera();
              onClose();
            }}
            className="min-h-[48px] px-2 -ml-2 rounded-xl inline-flex items-center gap-1.5 text-sm font-semibold text-[#0284C7]"
          >
            <ArrowLeft className="w-5 h-5" />
            <span>Volver</span>
          </button>
          <h3 className="text-base font-bold text-[#0F172A] truncate">{title}</h3>
          <div className="w-14" />
        </div>

        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          onChange={handleImageFileChange}
          className="hidden"
        />
        <div id={fileReaderElementId} className="hidden" />

        <div className="p-4 space-y-4 overflow-y-auto">
          <p className="text-xs text-[#64748B] text-center">{subtitle}</p>

          {loadingCima || scanningFile ? (
            <div className="rounded-2xl bg-[#F8FAFC] border border-[#E2E8F0] p-8 flex flex-col items-center justify-center text-center">
              <Loader2 className="w-8 h-8 text-[#0284C7] animate-spin" />
              <p className="mt-3 text-sm font-semibold text-[#0F172A]">
                {scanningFile ? 'Leyendo código en la imagen...' : statusMessage}
              </p>
            </div>
          ) : (
            <div className="space-y-2.5">
              <div className="relative rounded-2xl overflow-hidden bg-[#0F172A] aspect-[4/3] w-full flex items-center justify-center">
                <div id={readerElementId} className="w-full h-full" />
                {cameraActive && (
                  <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                    <div className="w-56 h-40 rounded-2xl border-2 border-[#0D9488]" />
                  </div>
                )}
                {cameraError && (
                  <div className="absolute inset-0 flex flex-col items-center justify-center p-5 text-center bg-[#0F172A] text-white">
                    <Camera className="w-8 h-8 text-[#0284C7] mb-2.5" />
                    <p className="text-xs leading-relaxed">{cameraError}</p>
                  </div>
                )}
              </div>

              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="w-full min-h-[48px] rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] text-[#0F172A] text-xs font-bold inline-flex items-center justify-center gap-2 active:scale-[0.99] transition"
              >
                <ImageUp className="w-4 h-4 text-[#0284C7]" />
                <span>Escanear desde foto o galería</span>
              </button>
            </div>
          )}

          {scanError && (
            <p className="rounded-xl bg-amber-50 border border-amber-200 px-3.5 py-2.5 text-xs font-medium text-[#B45309]">
              {scanError}
            </p>
          )}

          <form onSubmit={handleManualSubmit} className="space-y-2.5 pt-1">
            <label className="text-xs font-semibold text-[#0F172A] flex items-center gap-1.5">
              <Keyboard className="w-4 h-4 text-[#64748B]" />
              <span>Código Nacional (6 dígitos), EAN-13, QR o DataMatrix</span>
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                value={manualInput}
                onChange={(e) => setManualInput(e.target.value)}
                placeholder="Ej. 654321 o 8470006543219"
                className="flex-1 min-h-[48px] rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-3.5 text-sm font-mono-code text-[#0F172A] focus:bg-white focus:border-[#0284C7] focus:outline-none"
              />
              <button
                type="submit"
                disabled={loadingCima || scanningFile || !manualInput.trim()}
                className="min-h-[48px] px-4 rounded-xl bg-[#0284C7] text-white text-sm font-semibold hover:bg-sky-700 disabled:opacity-50 inline-flex items-center gap-1.5 shrink-0"
              >
                <Search className="w-4 h-4" />
                <span>Buscar</span>
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
};
