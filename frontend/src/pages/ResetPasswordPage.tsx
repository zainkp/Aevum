import { AlertCircle, CheckCircle2, Eye, EyeOff } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { AuthLayout } from '../components/AuthLayout';
import { useAuth } from '../context/AuthContext';

export function ResetPasswordPage() {
  const navigate = useNavigate();
  const { session, loading, updatePassword } = useAuth();

  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [updated, setUpdated] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    if (newPassword.length < 8) {
      setError('New password must be at least 8 characters long.');
      return;
    }

    if (newPassword !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    setSubmitting(true);
    const result = await updatePassword(newPassword);
    setSubmitting(false);

    if (result.error) {
      setError(result.error);
      return;
    }

    setUpdated(true);
  };

  if (loading) {
    return (
      <AuthLayout
        title="Set a new password"
        subtitle="Verifying your recovery link…"
      >
        <p className="font-body text-body text-ink-secondary py-4">
          Please wait while we verify your password reset session.
        </p>
      </AuthLayout>
    );
  }

  if (updated) {
    return (
      <AuthLayout
        title="Password updated"
        subtitle="Your new password is active."
      >
        <div
          role="status"
          className="p-4 rounded-control bg-sage-tint/70 border border-sage/30 flex items-start gap-2.5"
        >
          <CheckCircle2 className="w-5 h-5 text-sage-deep shrink-0 mt-0.5" strokeWidth={1.75} />
          <p className="font-body text-body text-ink text-pretty">
            Your password has been updated. You can now continue into your vault.
          </p>
        </div>

        <button
          type="button"
          onClick={() => navigate('/', { replace: true })}
          className="w-full min-h-[44px] px-5 py-2.5 rounded-control bg-ink text-surface font-label text-label hover:bg-ink/90 transition-colors duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage"
        >
          Continue to Overview
        </button>
      </AuthLayout>
    );
  }

  if (!session) {
    return (
      <AuthLayout
        title="Reset link required"
        subtitle="Open this page from the password reset link sent to your email."
        footer={
          <p>
            <Link
              to="/login"
              className="font-label text-ink hover:text-sage-deep underline underline-offset-4 transition-colors duration-state-change"
            >
              Back to sign in
            </Link>
          </p>
        }
      >
        <div
          role="alert"
          className="p-3.5 rounded-control bg-sunken border border-border flex items-start gap-2.5 text-ink-secondary"
        >
          <AlertCircle className="w-4 h-4 text-amber shrink-0 mt-0.5" strokeWidth={1.75} />
          <span className="font-body text-label text-ink">
            No active recovery session was found. Your reset link may have expired or already been used.
          </span>
        </div>

        <Link
          to="/forgot-password"
          className="w-full min-h-[44px] px-5 py-2.5 rounded-control bg-ink text-surface font-label text-label inline-flex items-center justify-center hover:bg-ink/90 transition-colors duration-state-change"
        >
          Request a new reset link
        </Link>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout
      title="Set a new password"
      subtitle="Choose a strong password for your Aevum account."
    >
      {error && (
        <div
          role="alert"
          className="p-3.5 rounded-control bg-sunken border border-clay/40 flex items-start gap-2.5 text-clay"
        >
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={1.75} />
          <span className="font-label text-label">{error}</span>
        </div>
      )}

      <form onSubmit={handleSubmit} className="flex flex-col gap-md" noValidate>
        <div className="flex flex-col gap-sm">
          <label htmlFor="reset-password" className="font-label text-label text-ink">
            New password
          </label>
          <div className="relative">
            <input
              id="reset-password"
              type={showPassword ? 'text' : 'password'}
              autoComplete="new-password"
              required
              minLength={8}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder="At least 8 characters"
              className="w-full min-h-[44px] pl-3.5 pr-11 py-2.5 rounded-control bg-surface border border-border font-body text-body text-ink placeholder:text-ink-tertiary focus:outline-none focus:border-sage focus:ring-2 focus:ring-sage/30"
            />
            <button
              type="button"
              onClick={() => setShowPassword((prev) => !prev)}
              aria-label={showPassword ? 'Hide password' : 'Show password'}
              className="absolute right-1 top-1/2 -translate-y-1/2 w-10 h-10 rounded-control inline-flex items-center justify-center text-ink-secondary hover:text-ink transition-colors duration-state-change"
            >
              {showPassword ? (
                <EyeOff className="w-4 h-4" strokeWidth={1.75} />
              ) : (
                <Eye className="w-4 h-4" strokeWidth={1.75} />
              )}
            </button>
          </div>
        </div>

        <div className="flex flex-col gap-sm">
          <label htmlFor="reset-confirm" className="font-label text-label text-ink">
            Confirm new password
          </label>
          <input
            id="reset-confirm"
            type={showPassword ? 'text' : 'password'}
            autoComplete="new-password"
            required
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            placeholder="Re-enter your new password"
            className="w-full min-h-[44px] px-3.5 py-2.5 rounded-control bg-surface border border-border font-body text-body text-ink placeholder:text-ink-tertiary focus:outline-none focus:border-sage focus:ring-2 focus:ring-sage/30"
          />
        </div>

        <button
          type="submit"
          disabled={submitting}
          className="mt-2 w-full min-h-[44px] px-5 py-2.5 rounded-control bg-ink text-surface font-label text-label hover:bg-ink/90 transition-colors duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage focus-visible:ring-offset-2 focus-visible:ring-offset-surface disabled:bg-sunken disabled:text-ink-secondary disabled:border disabled:border-border disabled:cursor-not-allowed"
        >
          {submitting ? 'Updating password…' : 'Update password'}
        </button>
      </form>
    </AuthLayout>
  );
}
