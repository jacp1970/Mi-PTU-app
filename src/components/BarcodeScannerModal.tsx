import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Camera,
  Flashlight,
  FlashlightOff,
  ImageUp,
  Keyboard,
  Loader2,
  RefreshCw,
  Search,
  ZoomIn,
} from 'lucide-react';
import {
  decodeBarcodeFromFile,
  decodeVideoFrame,
  warmUpBarcodeDecoder,
} from '../lib/barcodeDecoder';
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

type ExtendedTrackCapabilities = MediaTrackCapabilities & {
  torch?: boolean;
  zoom?: { min: number; max: number; step?: number };
  focusMode?: string[];
};

export const BarcodeScannerModal: React.FC<BarcodeScannerModalProps> = ({
  title = 'Escanear QR o código de barras',
  subtitle = 'Apunta al código de barras (EAN-13), QR o DataMatrix de la caja',
  lookupCima = true,
  onResult,
  onClose,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const scanTimerRef = useRef<number | null>(null);
  const cameraPhotoInputRef = useRef<HTMLInputElement | null>(null);
  const galleryInputRef = useRef<HTMLInputElement | null>(null);
  const handledRef = useRef(false);
  const mountedRef = useRef(true);
  const frameIndexRef = useRef(0);

  const [cameraError, setCameraError] = useState<string | null>(null);
  const [cameraActive, setCameraActive] = useState(false);
  const [initializingCamera, setInitializingCamera] = useState(true);
  const [rearCameras, setRearCameras] = useState<MediaDeviceInfo[]>([]);
  const [activeCameraIdx, setActiveCameraIdx] = useState(0);
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [zoomRange, setZoomRange] = useState<{ min: number; max: number } | null>(null);
  const [zoomedIn, setZoomedIn] = useState(false);

  const [manualInput, setManualInput] = useState('');
  const [loadingCima, setLoadingCima] = useState(false);
  const [scanningFile, setScanningFile] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const stopCamera = useCallback(() => {
    if (scanTimerRef.current !== null) {
      window.clearTimeout(scanTimerRef.current);
      scanTimerRef.current = null;
    }
    const stream = streamRef.current;
    if (stream) {
      streamRef.current = null;
      for (const track of stream.getTracks()) {
        try {
          track.stop();
        } catch {
          // Ignore track stop errors
        }
      }
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraActive(false);
    setTorchOn(false);
    setTorchSupported(false);
    setZoomRange(null);
    setZoomedIn(false);
  }, []);

  const processCode = useCallback(
    async (rawCode: string) => {
      const trimmed = rawCode.trim();
      if (!trimmed) {
        handledRef.current = false;
        return;
      }

      setScanError(null);
      try {
        if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
          navigator.vibrate(60);
        }
      } catch {
        // Ignore vibrate errors
      }

      try {
        stopCamera();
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
    },
    [lookupCima, onResult, stopCamera],
  );

  const startCamera = useCallback(
    async (preferredDeviceId?: string) => {
      stopCamera();
      setInitializingCamera(true);
      setCameraError(null);

      // Start loading the local WASM engine in parallel with opening the camera
      void warmUpBarcodeDecoder();

      if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
        setInitializingCamera(false);
        setCameraError(
          'Este navegador no permite abrir la cámara en directo. Usa el botón «Hacer foto al código» o escribe el Código Nacional abajo.',
        );
        return;
      }

      const constraintCandidates: MediaStreamConstraints[] = preferredDeviceId
        ? [
            {
              audio: false,
              video: {
                deviceId: { exact: preferredDeviceId },
                width: { ideal: 1920, min: 1024 },
                height: { ideal: 1080, min: 720 },
              },
            },
            {
              audio: false,
              video: { deviceId: { exact: preferredDeviceId } },
            },
          ]
        : [
            {
              audio: false,
              video: {
                facingMode: { ideal: 'environment' },
                width: { ideal: 1920, min: 1024 },
                height: { ideal: 1080, min: 720 },
              },
            },
            {
              audio: false,
              video: {
                facingMode: { ideal: 'environment' },
              },
            },
            {
              audio: false,
              video: true,
            },
          ];

      let stream: MediaStream | null = null;
      let lastErr: unknown = null;

      for (const constraints of constraintCandidates) {
        try {
          stream = await navigator.mediaDevices.getUserMedia(constraints);
          break;
        } catch (err) {
          lastErr = err;
        }
      }

      if (!mountedRef.current) {
        if (stream) {
          for (const t of stream.getTracks()) t.stop();
        }
        return;
      }

      if (!stream) {
        setInitializingCamera(false);
        const errName = lastErr instanceof Error ? lastErr.name : '';
        if (errName === 'NotAllowedError' || errName === 'PermissionDeniedError') {
          setCameraError(
            'Permiso de cámara denegado. Permite el acceso a la cámara en los ajustes del navegador o usa «Hacer foto al código».',
          );
        } else {
          setCameraError(
            'No se pudo abrir la cámara en directo. Puedes usar «Hacer foto al código» o escribir el Código Nacional abajo.',
          );
        }
        return;
      }

      streamRef.current = stream;

      const videoTrack = stream.getVideoTracks()[0];
      if (videoTrack) {
        try {
          const caps = (
            typeof videoTrack.getCapabilities === 'function' ? videoTrack.getCapabilities() : {}
          ) as ExtendedTrackCapabilities;

          if (caps.torch) {
            setTorchSupported(true);
          }

          if (caps.zoom && caps.zoom.max > caps.zoom.min) {
            setZoomRange({ min: caps.zoom.min, max: caps.zoom.max });
          }

          if (Array.isArray(caps.focusMode) && caps.focusMode.includes('continuous')) {
            await videoTrack.applyConstraints({
              advanced: [{ focusMode: 'continuous' } as MediaTrackConstraintSet],
            });
          }
        } catch {
          // Non-fatal: some browsers reject advanced track constraints
        }
      }

      // Discover available cameras (after permission is granted so labels/IDs are populated)
      try {
        const devices = await navigator.mediaDevices.enumerateDevices();
        const videoInputs = devices.filter((d) => d.kind === 'videoinput');
        const backInputs = videoInputs.filter((d) =>
          /back|rear|traser|environment|wide|macro/i.test(d.label),
        );
        const usable = backInputs.length >= 2 ? backInputs : videoInputs;
        if (mountedRef.current && usable.length > 1) {
          setRearCameras(usable);
          const currentId = videoTrack?.getSettings?.().deviceId;
          const foundIdx = usable.findIndex((d) => d.deviceId === currentId);
          if (foundIdx >= 0) setActiveCameraIdx(foundIdx);
        }
      } catch {
        // Ignore device enumeration errors
      }

      const video = videoRef.current;
      if (!video) {
        stopCamera();
        return;
      }

      video.srcObject = stream;
      try {
        await video.play();
      } catch {
        // On some iOS versions, autoPlay handles playback once srcObject is attached
      }

      if (!mountedRef.current) {
        stopCamera();
        return;
      }

      setInitializingCamera(false);
      setCameraActive(true);

      if (!canvasRef.current) {
        canvasRef.current = document.createElement('canvas');
      }

      const scanLoop = async () => {
        if (!mountedRef.current || handledRef.current || !streamRef.current) return;
        const vid = videoRef.current;
        const cvs = canvasRef.current;

        if (vid && cvs && vid.readyState >= 2 && vid.videoWidth > 0 && vid.videoHeight > 0) {
          const decoded = await decodeVideoFrame(vid, cvs, frameIndexRef.current++);
          if (decoded && mountedRef.current && !handledRef.current) {
            handledRef.current = true;
            await processCode(decoded);
            return;
          }
        }

        if (mountedRef.current && !handledRef.current && streamRef.current) {
          scanTimerRef.current = window.setTimeout(() => {
            void scanLoop();
          }, 120);
        }
      };

      scanTimerRef.current = window.setTimeout(() => {
        void scanLoop();
      }, 200);
    },
    [processCode, stopCamera],
  );

  useEffect(() => {
    mountedRef.current = true;
    handledRef.current = false;
    void startCamera();

    return () => {
      mountedRef.current = false;
      stopCamera();
    };
  }, [startCamera, stopCamera]);

  const handleToggleTorch = async () => {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track) return;
    const next = !torchOn;
    try {
      await track.applyConstraints({
        advanced: [{ torch: next } as MediaTrackConstraintSet],
      });
      setTorchOn(next);
    } catch {
      setTorchSupported(false);
    }
  };

  const handleToggleZoom = async () => {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track || !zoomRange) return;
    const nextZoomed = !zoomedIn;
    const targetZoom = nextZoomed
      ? Math.min(zoomRange.max, Math.max(zoomRange.min, 2))
      : zoomRange.min;
    try {
      await track.applyConstraints({
        advanced: [{ zoom: targetZoom } as MediaTrackConstraintSet],
      });
      setZoomedIn(nextZoomed);
    } catch {
      setZoomRange(null);
    }
  };

  const handleSwitchCamera = () => {
    if (rearCameras.length < 2) return;
    const nextIdx = (activeCameraIdx + 1) % rearCameras.length;
    setActiveCameraIdx(nextIdx);
    const nextDevice = rearCameras[nextIdx];
    if (nextDevice?.deviceId) {
      void startCamera(nextDevice.deviceId);
    }
  };

  const handleImageFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setScanningFile(true);
    setScanError(null);

    try {
      const decoded = await decodeBarcodeFromFile(file);
      if (decoded && decoded.trim()) {
        handledRef.current = true;
        await processCode(decoded);
      } else {
        setScanError(
          'No se detectó ningún QR, DataMatrix ni código de barras en la foto. Acerca más la cámara evitando reflejos o escribe los 6 dígitos del Código Nacional abajo.',
        );
      }
    } catch {
      setScanError(
        'No se pudo leer ningún código en esa imagen. Prueba con una foto más nítida y centrada en el código.',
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
              stopCamera();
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
          ref={cameraPhotoInputRef}
          type="file"
          accept="image/*"
          capture="environment"
          onChange={handleImageFileChange}
          className="hidden"
        />
        <input
          ref={galleryInputRef}
          type="file"
          accept="image/*"
          onChange={handleImageFileChange}
          className="hidden"
        />

        <div className="p-4 space-y-4 overflow-y-auto">
          <p className="text-xs text-[#64748B] text-center">{subtitle}</p>

          {loadingCima || scanningFile ? (
            <div className="rounded-2xl bg-[#F8FAFC] border border-[#E2E8F0] p-8 flex flex-col items-center justify-center text-center">
              <Loader2 className="w-8 h-8 text-[#0284C7] animate-spin" />
              <p className="mt-3 text-sm font-semibold text-[#0F172A]">
                {scanningFile ? 'Analizando código en la foto...' : statusMessage}
              </p>
            </div>
          ) : (
            <div className="space-y-2.5">
              <div className="relative rounded-2xl overflow-hidden bg-[#0F172A] aspect-[4/3] w-full flex items-center justify-center">
                <video
                  ref={videoRef}
                  playsInline
                  muted
                  autoPlay
                  className="w-full h-full object-cover"
                />

                {initializingCamera && !cameraError && (
                  <div className="absolute inset-0 flex flex-col items-center justify-center bg-[#0F172A] text-white gap-2">
                    <Loader2 className="w-7 h-7 text-[#0284C7] animate-spin" />
                    <p className="text-xs text-slate-300">Iniciando cámara HD...</p>
                  </div>
                )}

                {cameraActive && (
                  <>
                    <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                      <div className="w-60 h-36 rounded-2xl border-2 border-[#0D9488] shadow-[0_0_0_9999px_rgba(15,23,42,0.28)]" />
                    </div>

                    {/* Top controls inside viewfinder: Torch, 2x Zoom, Switch lens */}
                    <div className="absolute top-2.5 right-2.5 flex items-center gap-1.5">
                      {zoomRange && (
                        <button
                          type="button"
                          onClick={() => void handleToggleZoom()}
                          aria-label="Cambiar zoom"
                          className={`h-9 px-2.5 rounded-xl text-xs font-bold inline-flex items-center gap-1 backdrop-blur-sm border ${
                            zoomedIn
                              ? 'bg-[#0284C7] text-white border-[#0284C7]'
                              : 'bg-slate-900/65 text-white border-white/20'
                          }`}
                        >
                          <ZoomIn className="w-3.5 h-3.5" />
                          <span>{zoomedIn ? '2×' : '1×'}</span>
                        </button>
                      )}
                      {torchSupported && (
                        <button
                          type="button"
                          onClick={() => void handleToggleTorch()}
                          aria-label={torchOn ? 'Apagar linterna' : 'Encender linterna'}
                          className={`h-9 w-9 rounded-xl inline-flex items-center justify-center backdrop-blur-sm border ${
                            torchOn
                              ? 'bg-amber-400 text-slate-900 border-amber-300'
                              : 'bg-slate-900/65 text-white border-white/20'
                          }`}
                        >
                          {torchOn ? (
                            <FlashlightOff className="w-4 h-4" />
                          ) : (
                            <Flashlight className="w-4 h-4" />
                          )}
                        </button>
                      )}
                      {rearCameras.length > 1 && (
                        <button
                          type="button"
                          onClick={handleSwitchCamera}
                          aria-label="Cambiar lente de cámara"
                          className="h-9 w-9 rounded-xl bg-slate-900/65 text-white border border-white/20 inline-flex items-center justify-center backdrop-blur-sm"
                        >
                          <RefreshCw className="w-4 h-4" />
                        </button>
                      )}
                    </div>

                    <div className="pointer-events-none absolute bottom-2.5 inset-x-3 flex justify-center">
                      <span className="px-3 py-1 rounded-full bg-slate-900/70 text-[11px] font-semibold text-white backdrop-blur-sm">
                        Enfoca a 12–18 cm · QR, DataMatrix o EAN-13
                      </span>
                    </div>
                  </>
                )}

                {cameraError && (
                  <div className="absolute inset-0 flex flex-col items-center justify-center p-5 text-center bg-[#0F172A] text-white">
                    <Camera className="w-8 h-8 text-[#0284C7] mb-2.5" />
                    <p className="text-xs leading-relaxed">{cameraError}</p>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => cameraPhotoInputRef.current?.click()}
                  className="min-h-[48px] px-3 rounded-xl border border-[#0284C7] bg-[#E0F2FE]/60 text-[#0369A1] text-xs font-bold inline-flex items-center justify-center gap-1.5 active:scale-[0.99] transition"
                >
                  <Camera className="w-4 h-4 shrink-0" />
                  <span>Hacer foto</span>
                </button>
                <button
                  type="button"
                  onClick={() => galleryInputRef.current?.click()}
                  className="min-h-[48px] px-3 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] text-[#0F172A] text-xs font-bold inline-flex items-center justify-center gap-1.5 active:scale-[0.99] transition"
                >
                  <ImageUp className="w-4 h-4 text-[#0284C7] shrink-0" />
                  <span>Subir foto</span>
                </button>
              </div>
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
