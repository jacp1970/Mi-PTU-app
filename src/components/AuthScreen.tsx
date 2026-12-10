import React, { useState } from 'react';
import { Loader2, ShieldCheck, Users } from 'lucide-react';
import { signInWithGoogle } from '../lib/firebase';
import { Icon3D } from './Icon3D';
import { PWAInstallButton } from './PWAInstallButton';

interface AuthScreenProps {
  pendingInviteGroupName: string | null;
  pendingInviteCode: string | null;
}

export const AuthScreen: React.FC<AuthScreenProps> = ({
  pendingInviteGroupName,
  pendingInviteCode,
}) => {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleGoogleSignIn = async () => {
    setLoading(true);
    setError(null);
    try {
      await signInWithGoogle();
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg.includes('popup-closed-by-user')) {
        setError('Se cerró la ventana de acceso antes de terminar.');
      } else {
        setError('No se pudo iniciar sesión con Google. Revisa las ventanas emergentes.');
      }
      setLoading(false);
    }
  };

  return (
    <div className="min-h-[100dvh] w-full bg-[#E2E8F0] flex justify-center">
      <div className="w-full max-w-[430px] min-h-[100dvh] bg-[#F8FAFC] flex flex-col justify-between px-5 py-6 border-x border-[#E2E8F0]">
        <div className="space-y-5 my-auto">
          {/* Prominent App Logo Hero on Home Screen (Transparent Background) */}
          <div className="flex flex-col items-center text-center space-y-2">
            <div className="w-60 h-60 flex items-center justify-center">
              <img
                src="/assets/aistudio/1796848256327_cf5e4ace.jpg"
                alt="Logo Mi PTU"
                className="w-full h-full object-contain select-none"
              />
            </div>
            <div>
              <h1 className="text-2xl font-extrabold tracking-tight text-[#0F172A]">Mi PTU</h1>
              <p className="text-xs font-medium text-[#64748B]">
                Control familiar de medicación y farmacia
              </p>
            </div>
          </div>

          {pendingInviteCode && (
            <div className="rounded-2xl bg-white border border-[#0D9488] p-4 flex items-start gap-3">
              <Users className="w-5 h-5 text-[#0D9488] shrink-0 mt-0.5" />
              <div>
                <p className="text-xs font-bold text-[#0D9488]">Invitación familiar detectada</p>
                <p className="text-sm font-bold text-[#0F172A] mt-0.5">
                  {pendingInviteGroupName
                    ? `Unirse a "${pendingInviteGroupName}"`
                    : `Código: ${pendingInviteCode}`}
                </p>
                <p className="text-xs text-[#64748B] mt-1">
                  Inicia sesión para entrar directamente como administrador del grupo.
                </p>
              </div>
            </div>
          )}

          {/* Main Card */}
          <div className="rounded-2xl bg-white border border-[#E2E8F0] p-5 space-y-5">
            <div className="space-y-1.5">
              <h2 className="text-lg font-extrabold text-[#0F172A]">
                Tu botiquín familiar siempre al día
              </h2>
              <p className="text-sm text-[#64748B] leading-relaxed">
                Gestiona el Plan de Tratamiento Único (PTU), controla cajas por fecha de caducidad y
                lleva la tarjeta sanitaria con código de barras a la farmacia.
              </p>
            </div>

            <div className="space-y-3.5 pt-1">
              <div className="flex items-center gap-3.5">
                <Icon3D name="botiquin" size={68} />
                <div>
                  <p className="text-sm font-bold text-[#0F172A]">Stock automático o manual</p>
                  <p className="text-xs text-[#64748B]">Descuento por horario PTU sin descuadres</p>
                </div>
              </div>
              <div className="flex items-center gap-3.5">
                <Icon3D name="farmacia" size={68} />
                <div>
                  <p className="text-sm font-bold text-[#0F172A]">Modo mostrador de Farmacia</p>
                  <p className="text-xs text-[#64748B]">
                    Código CIP escaneable y lista de reposición
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-3.5">
                <Icon3D name="paciente" size={68} />
                <div>
                  <p className="text-sm font-bold text-[#0F172A]">Perfiles y tarjeta sanitaria</p>
                  <p className="text-xs text-[#64748B]">
                    Cada familiar con su CIP y foto/PDF de tarjeta
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-3.5">
                <Icon3D name="familia" size={68} />
                <div>
                  <p className="text-sm font-bold text-[#0F172A]">Sincronizado en familia</p>
                  <p className="text-xs text-[#64748B]">
                    Invita con un enlace y actualiza en tiempo real
                  </p>
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={handleGoogleSignIn}
              disabled={loading}
              className="w-full min-h-[52px] rounded-xl bg-[#0284C7] hover:bg-sky-700 active:scale-[0.99] text-white font-bold text-sm flex items-center justify-center gap-3 transition disabled:opacity-60"
            >
              {loading ? (
                <Loader2 className="w-5 h-5 animate-spin" />
              ) : (
                <svg
                  className="w-5 h-5 bg-white rounded-full p-0.5 shrink-0"
                  viewBox="0 0 24 24"
                  aria-hidden="true"
                >
                  <path
                    fill="#4285F4"
                    d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
                  />
                  <path
                    fill="#34A853"
                    d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
                  />
                  <path
                    fill="#FBBC05"
                    d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
                  />
                  <path
                    fill="#EA4335"
                    d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
                  />
                </svg>
              )}
              <span>Continuar con Google</span>
            </button>

            {error && (
              <p className="rounded-xl bg-red-50 border border-red-200 px-3.5 py-2.5 text-xs font-medium text-[#DC2626]">
                {error}
              </p>
            )}

            <PWAInstallButton />
          </div>
        </div>

        <div className="pt-6 flex items-center justify-center gap-2 text-xs text-[#64748B]">
          <ShieldCheck className="w-4 h-4 text-[#0D9488] shrink-0" />
          <span>Datos privados aislados por grupo familiar</span>
        </div>
      </div>
    </div>
  );
};
