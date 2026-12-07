import { useState } from 'react';
import { ShieldAlert, KeyRound, Loader2, Check } from 'lucide-react';
import { useSecurityStore } from '../../stores/securityStore';

interface MasterPasswordModalProps {
  isOpen: boolean;
  onClose: () => void;
  mode?: 'unlock' | 'setup'; // default unlock
}

export function MasterPasswordModal({ isOpen, onClose, mode = 'unlock' }: MasterPasswordModalProps) {
  const { unlock, setupMaster } = useSecurityStore();
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!isOpen) return null;

  // The component stays mounted while hidden: don't keep the typed password
  // around for the next time it opens.
  const close = () => {
    setPassword('');
    setConfirmPassword('');
    setError(null);
    onClose();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!password) return;

    setLoading(true);
    setError(null);

    try {
      if (mode === 'setup') {
        if (password !== confirmPassword) {
          setError('Passwords do not match.');
          setLoading(false);
          return;
        }
        if (password.length < 8) {
          setError('Password must be at least 8 characters long.');
          setLoading(false);
          return;
        }
        await setupMaster(password);
        close();
      } else {
        const success = await unlock(password);
        if (success) {
          close();
        } else {
          setError('Incorrect Master Password. Please try again.');
        }
      }
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4">
      <div className="relative flex flex-col w-full max-w-sm bg-surface-3 border border-[#d8e2e0] rounded-xl shadow-2xl p-6 text-center animate-fade-in text-xs">
        {/* Header Key Icon */}
        <div className="mx-auto p-4 rounded-full bg-[#00b857]/10 border border-[#00b857]/20 text-[#00b857] mb-4 w-14 h-14 flex items-center justify-center shrink-0">
          <KeyRound size={26} />
        </div>

        <h3 className="text-sm font-bold text-text-primary mb-1">
          {mode === 'setup' ? 'Set Master Password' : 'Enter Master Password'}
        </h3>
        <p className="text-[11px] text-text-secondary leading-relaxed max-w-[280px] mx-auto mb-6">
          {mode === 'setup'
            ? 'Encrypt your saved host passwords with a master password to prevent unauthorized access.'
            : 'Saved connection profile credentials are encrypted. Enter your password to decrypt and unlock.'}
        </p>

        {/* Form */}
        <form onSubmit={handleSubmit} className="flex flex-col gap-3">
          <div className="flex flex-col text-left gap-1.5">
            <span className="text-[11px] font-bold text-text-secondary uppercase tracking-wider">Master Password</span>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
              autoFocus
              className="w-full px-3 py-2 bg-surface-3 border border-border hover:border-border-hover rounded-lg text-xs text-text-primary
                         focus:outline-none focus:border-[#00b857] focus:ring-1 focus:ring-[#00b857]/20
                         transition-all duration-150 shadow-inner-sm"
            />
          </div>

          {mode === 'setup' && (
            <div className="flex flex-col text-left gap-1.5">
              <span className="text-[11px] font-bold text-text-secondary uppercase tracking-wider">Confirm Password</span>
              <input
                type="password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="••••••••"
                className="w-full px-3 py-2 bg-surface-3 border border-border hover:border-border-hover rounded-lg text-xs text-text-primary
                           focus:outline-none focus:border-[#00b857] focus:ring-1 focus:ring-[#00b857]/20
                           transition-all duration-150 shadow-inner-sm"
              />
            </div>
          )}

          {error && (
            <div className="mt-1 flex items-center gap-1.5 text-red-600 font-medium text-left">
              <ShieldAlert size={12} className="shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {/* Buttons */}
          <div className="flex items-center gap-2 mt-4">
            <button
              type="button"
              onClick={close}
              disabled={loading}
              className="flex-1 py-2 bg-surface-2 hover:bg-surface-hover text-text-primary font-semibold rounded-lg transition-all cursor-pointer border-none"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={loading || !password}
              className="flex-1 flex items-center justify-center gap-1.5 py-2 bg-[#00b857] hover:bg-[#009b46] disabled:opacity-50 text-white font-bold rounded-lg shadow-md hover:shadow-[#00b857]/10 active:scale-95 transition-all cursor-pointer border-none"
            >
              {loading ? (
                <Loader2 size={12} className="animate-spin" />
              ) : (
                <Check size={12} />
              )}
              <span>{mode === 'setup' ? 'Set Password' : 'Unlock'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
