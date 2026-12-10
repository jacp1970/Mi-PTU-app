import React, { useEffect, useRef } from 'react';
import JsBarcode from 'jsbarcode';

interface BarcodeDisplayProps {
  value: string;
  label?: string;
}

export const BarcodeDisplay: React.FC<BarcodeDisplayProps> = ({ value, label }) => {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const cleanValue = value.trim();

  useEffect(() => {
    if (!svgRef.current || !cleanValue) return;
    try {
      JsBarcode(svgRef.current, cleanValue, {
        format: 'CODE128',
        lineColor: '#000000',
        background: '#FFFFFF',
        width: 2.2,
        height: 76,
        displayValue: false,
        margin: 8,
      });
    } catch {
      // Fallback if unsupported characters are typed
    }
  }, [cleanValue]);

  if (!cleanValue) return null;

  return (
    <div className="rounded-2xl bg-white border-2 border-slate-900/10 p-4 flex flex-col items-center justify-center">
      <div className="w-full overflow-x-auto flex justify-center bg-white py-1">
        <svg
          ref={svgRef}
          aria-label={`Código de barras ${cleanValue}`}
          className="max-w-full h-auto"
        />
      </div>
      <div className="mt-2 flex items-center gap-2 text-sm font-semibold text-slate-900 font-mono-code tracking-wider tabular-nums">
        <span>{cleanValue}</span>
      </div>
      {label && <p className="mt-0.5 text-xs text-slate-500">{label}</p>}
    </div>
  );
};
