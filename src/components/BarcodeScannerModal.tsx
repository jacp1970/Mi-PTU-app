import React, { useEffect, useRef, useState } from 'react';
import { Html5Qrcode, Html5QrcodeSupportedFormats } from 'html5-qrcode';
import { ArrowLeft, Camera, Keyboard, Loader2, Search } from 'lucide-react';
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

export const BarcodeScannerModal: React.FC<BarcodeScannerModalProps> = ({
  title = 'Escanear caja',
  subtitle = 'Apunta al código EAN-13 o al DataMatrix de la caja',
  lookupCima = true,
  onResult,
  onClose,
}) => {
  const scannerRef = useRef<Html5Qrcode | null>(null);
  const handledRef = useRef(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [cameraActive, setCameraActive] = useState(false);
  const [manualInput, setManualInput] = useState('');
  const [loadingCima, setLoadingCima] = useState(false);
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
        html5QrCode = new Html5Qrcode('mi-ptu-qr-reader', {
          formatsToSupport: [
            Html5QrcodeSupportedFormats.EAN_13,
            Html5QrcodeSupportedFormats.DATA_MATRIX,
            Html5QrcodeSupportedFormats.QR_CODE,
            Html5QrcodeSupportedFormats.CODE_128,
          ],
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
            'No se pudo abrir la cámara. Introduce el Código Nacional (6 dígitos) o código abajo.',
          );
        }
      }
    };

    void startCamera();

    return () => {
      mounted = false;
      void stopCamera();
    };
  }, []);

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

        <div className="p-4 space-y-4 overflow-y-auto">
          <p className="text-xs text-[#64748B] text-center">{subtitle}</p>

          {loadingCima ? (
            <div className="rounded-2xl bg-[#F8FAFC] border border-[#E2E8F0] p-8 flex flex-col items-center justify-center text-center">
              <Loader2 className="w-8 h-8 text-[#0284C7] animate-spin" />
              <p className="mt-3 text-sm font-semibold text-[#0F172A]">{statusMessage}</p>
            </div>
          ) : (
            <div className="relative rounded-2xl overflow-hidden bg-[#0F172A] aspect-[4/3] w-full flex items-center justify-center">
              <div id="mi-ptu-qr-reader" className="w-full h-full" />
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
          )}

          <form onSubmit={handleManualSubmit} className="space-y-2.5 pt-1">
            <label className="text-xs font-semibold text-[#0F172A] flex items-center gap-1.5">
              <Keyboard className="w-4 h-4 text-[#64748B]" />
              <span>Código Nacional (6 dígitos), EAN-13 o DataMatrix</span>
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
                disabled={loadingCima || !manualInput.trim()}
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
