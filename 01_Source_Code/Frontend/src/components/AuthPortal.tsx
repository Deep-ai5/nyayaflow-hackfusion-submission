import React, { useEffect, useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { api, ApiHttpError, setAuthToken } from '../api/client';
import type { AuthConfigResponse, AuthUser } from '../../../Other_Files/shared/types';
import { AnimatedTabs } from '../../components/ui/animated-tabs';
import { SvgMicWave, SvgSpinnerArc } from './icons/BespokeIcons';

interface AuthPortalProps {
  authConfig: AuthConfigResponse | null;
  requestedRouteLabel?: string | null;
  requiredRoleHint?: string | null;
  onAuthenticated: (token: string, user: AuthUser) => void;
  onOpenPublicTraces: () => void;
}

type AuthModeTab = 'login' | 'register' | 'setup';
const inputStyle = 'tactile-input w-full px-3.5 py-3 text-[16px] sm:text-base';

export const AuthPortal: React.FC<AuthPortalProps> = ({
  authConfig,
  requestedRouteLabel,
  requiredRoleHint,
  onAuthenticated,
  onOpenPublicTraces,
}) => {
  const firstRunRequired = Boolean(authConfig?.first_run_setup_required);
  const [mode, setMode] = useState<AuthModeTab>(firstRunRequired ? 'setup' : 'login');

  const [email, setEmail] = useState('');
  const [fullName, setFullName] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showSetupPassword, setShowSetupPassword] = useState(false);
  const [showSetupConfirm, setShowSetupConfirm] = useState(false);
  const [setupEmail, setSetupEmail] = useState(
    authConfig?.suggested_admin_email ?? 'judge@example.invalid'
  );
  const [setupName, setSetupName] = useState('District Developer Admin');
  const [setupPassword, setSetupPassword] = useState('');
  const [setupConfirmPassword, setSetupConfirmPassword] = useState('');

  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);

  useEffect(() => {
    if (authConfig?.first_run_setup_required) {
      setMode('setup');
      if (authConfig.suggested_admin_email) {
        setSetupEmail(authConfig.suggested_admin_email);
      }
    } else if (mode === 'setup') {
      setMode('login');
    }
  }, [authConfig?.first_run_setup_required, authConfig?.suggested_admin_email]);

  const handleSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErrorMsg(null);
    setInfoMsg(null);
    try {
      try {
        const res = await api.login({ email: email.trim(), password });
        setAuthToken(res.token);
        onAuthenticated(res.token, res.user);
        return;
      } catch (err) {
        const isUnauthorized = err instanceof ApiHttpError && err.status === 401;
        if (
          isUnauthorized &&
          authConfig?.supabase_auth_enabled &&
          authConfig.supabase_url &&
          authConfig.supabase_anon_key
        ) {
          const supa = await api.loginWithSupabase(
            authConfig.supabase_url,
            authConfig.supabase_anon_key,
            email.trim(),
            password
          );
          onAuthenticated(supa.token, supa.user);
          return;
        }
        throw err;
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to sign in.');
    } finally {
      setBusy(false);
    }
  };

  const handleCitizenSignUp = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErrorMsg(null);
    setInfoMsg(null);
    try {
      const res = await api.registerCitizen({
        email: email.trim(),
        full_name: fullName.trim(),
        password,
      });
      setAuthToken(res.token);
      onAuthenticated(res.token, res.user);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to create citizen account.');
    } finally {
      setBusy(false);
    }
  };

  const handleClaimFirstRunAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setInfoMsg(null);
    if (setupPassword.length < 8) {
      setErrorMsg('Developer/Admin password must be at least 8 characters long.');
      return;
    }
    if (setupPassword !== setupConfirmPassword) {
      setErrorMsg('Passwords do not match.');
      return;
    }
    setBusy(true);
    try {
      const res = await api.setupFirstAdmin({
        email: setupEmail.trim(),
        full_name: setupName.trim(),
        password: setupPassword,
      });
      setAuthToken(res.token);
      onAuthenticated(res.token, res.user);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Initial Developer setup failed.');
    } finally {
      setBusy(false);
    }
  };

  const tabItems = [
    ...(firstRunRequired
      ? [{ id: 'setup' as const, label: 'First-Time Dev Setup' }]
      : []),
    { id: 'login' as const, label: 'Sign In' },
    { id: 'register' as const, label: 'Citizen Sign Up' },
  ];

  return (
    <div className="h-full">
      <div className="rounded-[28px] bg-white text-foreground p-5 sm:p-8 h-full flex flex-col justify-between space-y-6 shadow-xs">
        <div className="space-y-6">
        <div className="flex flex-wrap sm:flex-nowrap items-start justify-between gap-4 border-b border-border pb-5">
          <div className="space-y-1 min-w-0">
            <h2 className="text-[28px] sm:text-[32px] font-normal tracking-[-0.02em] leading-tight">
              {mode === 'setup' ? 'Set up NyayaFlow' : mode === 'register' ? 'Create a citizen account' : 'Sign in to NyayaFlow'}
            </h2>
            <p className="text-[13.5px] text-dim max-w-md leading-relaxed">
              File a complaint, track a repair or open your staff workspace.
            </p>
          </div>

          <button
            type="button"
            onClick={onOpenPublicTraces}
            className="tactile-btn-secondary min-h-10 px-4 text-[12.5px] whitespace-nowrap shrink-0"
          >
            Public Traces
          </button>
        </div>

        {(requestedRouteLabel || requiredRoleHint) && (
          <div className="px-4 py-3 rounded-2xl bg-column text-[12.5px] flex flex-wrap items-center justify-between gap-2">
            <div>
              <span className="font-semibold">
                {requestedRouteLabel ?? 'Protected Screen'}
              </span> · {requiredRoleHint ?? 'Sign in to continue'}
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3">
          <AnimatedTabs
            ariaLabel="Authentication mode"
            value={mode}
            onChange={(next) => {
              setMode(next);
              setErrorMsg(null);
              setInfoMsg(null);
            }}
            items={tabItems}
          />
          {authConfig?.supabase_auth_enabled && (
            <span className="text-[11px] font-mono text-[#1C7A4C]">
              Supabase Auth + JWT Active
            </span>
          )}
        </div>

        {errorMsg && (
          <div
            role="alert"
            className="px-4 py-3 rounded-2xl bg-danger-tint text-xs text-danger-ink font-semibold"
          >
            {errorMsg}
          </div>
        )}
        {infoMsg && (
          <div className="px-4 py-3 rounded-2xl bg-success-tint text-xs text-success-ink font-semibold">
            {infoMsg}
          </div>
        )}

        {mode === 'setup' && firstRunRequired ? (
          <form onSubmit={handleClaimFirstRunAdmin} className="space-y-4">
            <div className="px-4 py-3 rounded-2xl bg-warn-tint text-sm text-warn-ink leading-relaxed">
              Create the first administrator account to manage staff and open the developer workspace. This option closes after setup.
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <label className="block space-y-1.5 text-xs">
                <span className="font-semibold text-sm">Developer / Admin Email</span>
                <input
                  type="email"
                  required
                  value={setupEmail}
                  onChange={(e) => setSetupEmail(e.target.value)}
                  placeholder="developer@example.com"
                  className={inputStyle}
                />
              </label>

              <label className="block space-y-1.5 text-xs">
                <span className="font-semibold text-sm">Display Name</span>
                <input
                  type="text"
                  required
                  minLength={2}
                  value={setupName}
                  onChange={(e) => setSetupName(e.target.value)}
                  placeholder="District Developer Admin"
                  className={inputStyle}
                />
              </label>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <label className="block space-y-1.5 text-xs">
                <span className="font-semibold text-sm">Create Password (min 8 chars)</span>
                <div className="relative">
                  <input
                    type={showSetupPassword ? 'text' : 'password'}
                    required
                    minLength={8}
                    autoComplete="new-password"
                    value={setupPassword}
                    onChange={(e) => setSetupPassword(e.target.value)}
                    placeholder="Choose a strong passcode"
                    className={`${inputStyle} pr-11`}
                  />
                  <button
                    type="button"
                    onClick={() => setShowSetupPassword((v) => !v)}
                    aria-label={showSetupPassword ? 'Hide password' : 'Show password'}
                    aria-pressed={showSetupPassword}
                    className="absolute inset-y-0 right-0 px-3.5 flex items-center text-dim hover:text-foreground"
                  >
                    {showSetupPassword ? <EyeOff className="size-4" aria-hidden="true" /> : <Eye className="size-4" aria-hidden="true" />}
                  </button>
                </div>
              </label>

              <label className="block space-y-1.5 text-xs">
                <span className="font-semibold text-sm">Confirm Password</span>
                <div className="relative">
                  <input
                    type={showSetupConfirm ? 'text' : 'password'}
                    required
                    minLength={8}
                    autoComplete="new-password"
                    value={setupConfirmPassword}
                    onChange={(e) => setSetupConfirmPassword(e.target.value)}
                    placeholder="Re-enter passcode"
                    className={`${inputStyle} pr-11`}
                  />
                  <button
                    type="button"
                    onClick={() => setShowSetupConfirm((v) => !v)}
                    aria-label={showSetupConfirm ? 'Hide confirm password' : 'Show confirm password'}
                    aria-pressed={showSetupConfirm}
                    className="absolute inset-y-0 right-0 px-3.5 flex items-center text-dim hover:text-foreground"
                  >
                    {showSetupConfirm ? <EyeOff className="size-4" aria-hidden="true" /> : <Eye className="size-4" aria-hidden="true" />}
                  </button>
                </div>
              </label>
            </div>

            <div className="pt-1 flex flex-wrap items-center justify-between gap-3">
              <button
                type="submit"
                disabled={busy}
                className="tactile-btn-primary inline-flex items-center justify-center gap-2 px-5 py-3 text-base disabled:opacity-60"
              >
                {busy && <SvgSpinnerArc className="w-3.5 h-3.5 animate-spin" />}
                <span>Create administrator account</span>
              </button>
            </div>
          </form>
        ) : mode === 'register' ? (
          <form onSubmit={handleCitizenSignUp} className="space-y-4">
            <div className="px-4 py-3 rounded-2xl bg-column text-sm text-dim">
              Track your own complaints privately. For staff access, contact your supervisor or administrator.
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <label className="block space-y-1.5 text-xs">
                <span className="font-semibold text-sm">Full Name</span>
                <input
                  type="text"
                  required
                  minLength={2}
                  autoComplete="name"
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="Ramesh Kulkarni"
                  className={inputStyle}
                />
              </label>

              <label className="block space-y-1.5 text-xs">
                <span className="font-semibold text-sm">Email Address</span>
                <input
                  type="email"
                  required
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="citizen@example.com"
                  className={inputStyle}
                />
              </label>
            </div>

            <label className="block space-y-1.5 text-xs">
              <span className="font-semibold text-sm">Password (min 8 characters)</span>
              <div className="relative">
                <input
                  type={showPassword ? 'text' : 'password'}
                  required
                  minLength={8}
                  autoComplete="new-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="At least 8 characters"
                  className={`${inputStyle} pr-11`}
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  aria-pressed={showPassword}
                  className="absolute inset-y-0 right-0 px-3.5 flex items-center text-dim hover:text-foreground"
                >
                  {showPassword ? <EyeOff className="size-4" aria-hidden="true" /> : <Eye className="size-4" aria-hidden="true" />}
                </button>
              </div>
            </label>

            <div className="pt-1 flex flex-wrap items-center justify-between gap-3">
              <span className="inline-flex items-center gap-1.5 text-sm text-dim">
                <SvgMicWave className="w-3.5 h-3.5" />
                <span>Use voice or text to file a complaint.</span>
              </span>
              <button
                type="submit"
                disabled={busy}
                className="tactile-btn-primary inline-flex items-center justify-center gap-2 px-5 py-3 text-base disabled:opacity-60"
              >
                {busy && <SvgSpinnerArc className="w-3.5 h-3.5 animate-spin" />}
                <span>Create Citizen Account</span>
              </button>
            </div>
          </form>
        ) : (
          <form onSubmit={handleSignIn} className="space-y-4">
            <div className="grid gap-4">
              <label className="block space-y-1.5 text-xs">
                <span className="font-semibold text-sm">Email Address</span>
                <input
                  type="email"
                  required
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@example.com"
                  className={inputStyle}
                />
              </label>

              <label className="block space-y-1.5 text-xs">
                <span className="font-semibold text-sm">Password</span>
                <div className="relative">
                  <input
                    type={showPassword ? 'text' : 'password'}
                    required
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Enter your password"
                    className={`${inputStyle} pr-11`}
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    aria-pressed={showPassword}
                    className="absolute inset-y-0 right-0 px-3.5 flex items-center text-dim hover:text-foreground"
                  >
                    {showPassword ? <EyeOff className="size-4" aria-hidden="true" /> : <Eye className="size-4" aria-hidden="true" />}
                  </button>
                </div>
              </label>
            </div>

            <div className="pt-1 flex flex-wrap items-center justify-between gap-3">
              <button
                type="submit"
                disabled={busy}
                className="tactile-btn-primary w-full inline-flex justify-center items-center gap-2 px-5 py-3 text-base disabled:opacity-60"
              >
                {busy && <SvgSpinnerArc className="w-3.5 h-3.5 animate-spin" />}
                <span>Sign In</span>
              </button>
            </div>
          </form>
        )}

        </div>

        <div className="pt-4 border-t border-border grid grid-cols-1 sm:grid-cols-3 gap-2 text-sm">
          {[
            ['Citizen', 'File and track your own complaints.'],
            ['Officer', 'Review cases and coordinate repairs in your area.'],
            ['Administrator', 'Manage teams, policies and safety checks.'],
          ].map(([role, hint]) => (
            <div key={role} className="p-3 rounded-2xl bg-column">
              <div className="font-semibold">{role}</div>
              <p className="text-dim mt-1 leading-snug">{hint}</p>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
