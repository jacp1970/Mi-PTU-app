import React, { useState } from 'react';
import {
  BriefcaseMedical,
  Cross,
  HeartPulse,
  QrCode,
  UserRound,
  UsersRound,
} from 'lucide-react';

export type Icon3DType =
  | 'familia'
  | 'paciente'
  | 'farmacia'
  | 'botiquin'
  | 'escaner'
  | 'logo';

const ICON_PATHS: Record<Icon3DType, string> = {
  familia: '/assets/aistudio/1796848242391_7cad1fdf.jpg',
  paciente: '/assets/aistudio/1796848218715_61b2b37e.jpg',
  farmacia: '/assets/aistudio/1796848200236_07820a97.jpg',
  botiquin: '/assets/aistudio/1796848157743_ee605e9e.jpg',
  escaner: '/icons/escaner-3d.png',
  logo: '/assets/aistudio/1796848256327_cf5e4ace.jpg',
};

const ICON_ALTS: Record<Icon3DType, string> = {
  familia: 'Familias',
  paciente: 'Pacientes',
  farmacia: 'Farmacia',
  botiquin: 'Botiquín',
  escaner: 'Escáner',
  logo: 'Mi PTU',
};

interface Icon3DProps {
  name: Icon3DType;
  size?: number;
  className?: string;
}

const FlatFallbackIcon: React.FC<{ name: Icon3DType; size: number; className?: string }> = ({
  name,
  size,
  className = '',
}) => {
  const iconSize = Math.max(18, Math.round(size * 0.62));
  const boxStyle = { width: size, height: size };

  switch (name) {
    case 'logo':
      return (
        <div
          style={boxStyle}
          className={`rounded-xl bg-[#0284C7] text-white flex items-center justify-center shrink-0 ${className}`}
          aria-hidden="true"
        >
          <HeartPulse style={{ width: iconSize, height: iconSize }} strokeWidth={2.25} />
        </div>
      );
    case 'botiquin':
      return (
        <div
          style={boxStyle}
          className={`rounded-xl bg-[#E0F2FE] text-[#0284C7] flex items-center justify-center shrink-0 ${className}`}
          aria-hidden="true"
        >
          <BriefcaseMedical style={{ width: iconSize, height: iconSize }} strokeWidth={2.2} />
        </div>
      );
    case 'farmacia':
      return (
        <div
          style={boxStyle}
          className={`rounded-xl bg-[#CCFBF1] text-[#0D9488] flex items-center justify-center shrink-0 ${className}`}
          aria-hidden="true"
        >
          <Cross style={{ width: iconSize, height: iconSize }} strokeWidth={2.4} />
        </div>
      );
    case 'paciente':
      return (
        <div
          style={boxStyle}
          className={`rounded-xl bg-[#E0F2FE] text-[#0284C7] flex items-center justify-center shrink-0 ${className}`}
          aria-hidden="true"
        >
          <UserRound style={{ width: iconSize, height: iconSize }} strokeWidth={2.2} />
        </div>
      );
    case 'familia':
      return (
        <div
          style={boxStyle}
          className={`rounded-xl bg-[#CCFBF1] text-[#0D9488] flex items-center justify-center shrink-0 ${className}`}
          aria-hidden="true"
        >
          <UsersRound style={{ width: iconSize, height: iconSize }} strokeWidth={2.2} />
        </div>
      );
    case 'escaner':
      return (
        <div
          style={boxStyle}
          className={`rounded-xl bg-[#E0F2FE] text-[#0284C7] flex items-center justify-center shrink-0 ${className}`}
          aria-hidden="true"
        >
          <QrCode style={{ width: iconSize, height: iconSize }} strokeWidth={2.2} />
        </div>
      );
  }
};

export const Icon3D: React.FC<Icon3DProps> = ({ name, size = 56, className = '' }) => {
  const [failed, setFailed] = useState(false);

  if (failed) {
    return <FlatFallbackIcon name={name} size={size} className={className} />;
  }

  return (
    <div
      className={`inline-flex items-center justify-center select-none shrink-0 ${className}`}
      style={{ width: size, height: size }}
    >
      <img
        src={ICON_PATHS[name]}
        alt={ICON_ALTS[name]}
        width={size}
        height={size}
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        className="w-full h-full object-contain"
      />
    </div>
  );
};
