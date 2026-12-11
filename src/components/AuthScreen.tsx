import React, { useEffect, useState } from 'react';
import { Loader2, Mail, Users } from 'lucide-react';
import {
  AuthFriendlyError,
  resendConfirmationEmail,
  signInWithEmail,
  signUpWithEmail,
  translateSupabaseAuthError,
} from '../lib/supabase';

interface AuthScreenProps {
  pendingInviteGroupName: string | null;
  pendingInviteCode: string | null;
  initialNotice?: string | null;
}

export const AuthScreen: React.FC<AuthScreenProps> = ({
  pendingInviteGroupName,
  pendingInviteCode,
  initialNotice = null,
}) => {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [resending, setResending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showResendConfirmation, setShowResendConfirmation] = useState(false);
  const [infoMessage, setInfoMessage] = useState<string | null>(initialNotice);

  useEffect(() => {
    if (initialNotice) {
      setInfoMessage(initialNotice);
    }
  }, [initialNotice]);

  useEffect(() => {
    const searchParams = new URLSearchParams(window.location.search);
    const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    const urlError =
      searchParams.get('error_description') ||
      hashParams.get('error_description') ||
      searchParams.get('error') ||
      hashParams.get('error');

    if (urlError) {
      const translated = translateSupabaseAuthError(urlError.replace(/\+/g, ' '));
      setError(translated.message);
      const cleanUrl = new URL(window.location.href);
      cleanUrl.searchParams.delete('error');
      cleanUrl.searchParams.delete('error_code');
      cleanUrl.searchParams.delete('error_description');
      cleanUrl.hash = '';
      window.history.replaceState({}, '', cleanUrl.pathname + cleanUrl.search);
    }
  }, []);

  const handleEmailAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    setInfoMessage(null);
    setShowResendConfirmation(false);
    try {
      if (mode === 'register') {
        const res = await signUpWithEmail(
          email,
          password,
          displayName || email.split('@')[0],
          pendingInviteCode,
        );
        if (res.user && !res.session) {
          setInfoMessage(
            'Cuenta creada. Revisa tu correo electrónico (y la carpeta de spam) para confirmar tu cuenta antes de iniciar sesión.',
          );
          setMode('login');
        }
      } else {
        await signInWithEmail(email, password);
      }
    } catch (err) {
      if (err instanceof AuthFriendlyError && err.code === 'email_not_confirmed') {
        setShowResendConfirmation(true);
      }
      setError(err instanceof Error ? err.message : 'No se pudo iniciar sesión.');
    } finally {
      setLoading(false);
    }
  };

  const handleResendConfirmation = async () => {
    if (!email.trim()) return;
    setResending(true);
    setError(null);
    try {
      await resendConfirmationEmail(email, pendingInviteCode);
      setShowResendConfirmation(false);
      setInfoMessage(
        'Correo de confirmación reenviado. Revisa tu bandeja de entrada o spam y pulsa el enlace.',
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo reenviar el correo.');
    } finally {
      setResending(false);
    }
  };

  return (
    <div className="min-h-[100dvh] w-full bg-[#E2E8F0] flex justify-center">
      <div className="w-full max-w-[430px] min-h-[100dvh] bg-[#F8FAFC] flex flex-col justify-center px-5 py-6 border-x border-[#E2E8F0]">
        <div className="space-y-4 my-auto">
          {/* Prominent App Logo Hero on Home Screen (Transparent Background) */}
          <div className="flex flex-col items-center text-center space-y-2">
            <div className="w-52 h-52 flex items-center justify-center">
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
                  Inicia sesión o crea una cuenta para unirte directamente al grupo familiar.
                </p>
              </div>
            </div>
          )}

          {/* Main Auth Card (Supabase Email & Password Auth) */}
          <div className="rounded-2xl bg-white border border-[#E2E8F0] p-5 space-y-4">
            <div className="grid grid-cols-2 gap-1.5 rounded-xl bg-[#F8FAFC] p-1 border border-[#E2E8F0]">
              <button
                type="button"
                onClick={() => {
                  setMode('login');
                  setError(null);
                  setInfoMessage(null);
                  setShowResendConfirmation(false);
                }}
                className={`min-h-[42px] rounded-lg text-xs font-extrabold transition ${
                  mode === 'login' ? 'bg-[#0284C7] text-white' : 'text-[#64748B]'
                }`}
              >
                Iniciar sesión
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode('register');
                  setError(null);
                  setInfoMessage(null);
                  setShowResendConfirmation(false);
                }}
                className={`min-h-[42px] rounded-lg text-xs font-extrabold transition ${
                  mode === 'register' ? 'bg-[#0284C7] text-white' : 'text-[#64748B]'
                }`}
              >
                Crear cuenta
              </button>
            </div>

            <form onSubmit={handleEmailAuth} className="space-y-3">
              {mode === 'register' && (
                <div>
                  <label className="block text-xs font-semibold text-[#0F172A] mb-1">
                    Tu nombre
                  </label>
                  <input
                    type="text"
                    required
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder="Ej. Juan Pérez"
                    className="w-full min-h-[48px] rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-3.5 text-sm text-[#0F172A] focus:bg-white focus:border-[#0284C7] focus:outline-none"
                  />
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-[#0F172A] mb-1">
                  Correo electrónico
                </label>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="correo@ejemplo.com"
                  className="w-full min-h-[48px] rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-3.5 text-sm text-[#0F172A] focus:bg-white focus:border-[#0284C7] focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#0F172A] mb-1">
                  Contraseña
                </label>
                <input
                  type="password"
                  required
                  minLength={6}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Mínimo 6 caracteres"
                  className="w-full min-h-[48px] rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-3.5 text-sm text-[#0F172A] focus:bg-white focus:border-[#0284C7] focus:outline-none"
                />
              </div>

              <button
                type="submit"
                disabled={loading}
                className="w-full min-h-[52px] rounded-xl bg-[#0284C7] hover:bg-sky-700 active:scale-[0.99] text-white font-bold text-sm flex items-center justify-center gap-2.5 transition disabled:opacity-60"
              >
                {loading ? (
                  <Loader2 className="w-5 h-5 animate-spin" />
                ) : (
                  <Mail className="w-4 h-4" />
                )}
                <span>{mode === 'login' ? 'Iniciar sesión' : 'Crear cuenta'}</span>
              </button>
            </form>

            {infoMessage && (
              <p className="rounded-xl bg-emerald-50 border border-emerald-200 px-3.5 py-2.5 text-xs font-medium text-[#16A34A]">
                {infoMessage}
              </p>
            )}

            {error && (
              <div className="rounded-xl bg-red-50 border border-red-200 px-3.5 py-2.5 space-y-2">
                <p className="text-xs font-medium text-[#DC2626]">{error}</p>
                {showResendConfirmation && email.trim() && (
                  <button
                    type="button"
                    onClick={handleResendConfirmation}
                    disabled={resending}
                    className="text-xs font-bold text-[#0284C7] underline underline-offset-2 disabled:opacity-50"
                  >
                    {resending ? 'Reenviando...' : 'Reenviar correo de confirmación'}
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
