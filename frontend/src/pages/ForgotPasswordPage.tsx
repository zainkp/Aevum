import { AlertCircle, CheckCircle2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { AuthLayout } from '../components/AuthLayout';
import { useAuth } from '../context/AuthContext';

export function ForgotPasswordPage() {
  const { requestPasswordReset } = useAuth();

  const [email, setEmail] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSent(false);

    if (!email.trim()) {
      setError('Please enter your email address.');
      return;
    }

    setSubmitting(true);
    const result = await requestPasswordReset(email);
    setSubmitting(false);

    if (result.error) {
      setError(result.error);
      return;
    }

    setSent(true);
  };

  return (
    <AuthLayout
      title="Reset your password"
      subtitle="Enter your email address and we will send you a link to set a new password."
      footer={
        <p>
          Remembered your password?{' '}
          <Link
            to="/login"
            className="font-label text-ink hover:text-sage-deep underline underline-offset-4 transition-colors duration-state-change"
          >
            Back to sign in
          </Link>
        </p>
      }
    >
      {sent && (
        <div
          role="status"
          className="p-3.5 rounded-control bg-sage-tint/70 border border-sage/30 flex items-start gap-2.5"
        >
          <CheckCircle2 className="w-4 h-4 text-sage-deep shrink-0 mt-0.5" strokeWidth={1.75} />
          <span className="font-body text-label text-ink text-pretty">
            If an account matches <span className="font-medium">{email.trim()}</span>, a password reset link has been sent. Please check your inbox.
          </span>
        </div>
      )}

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
          <label htmlFor="forgot-email" className="font-label text-label text-ink">
            Email address
          </label>
          <input
            id="forgot-email"
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@example.com"
            className="w-full min-h-[44px] px-3.5 py-2.5 rounded-control bg-surface border border-border font-body text-body text-ink placeholder:text-ink-tertiary focus:outline-none focus:border-sage focus:ring-2 focus:ring-sage/30"
          />
        </div>

        <button
          type="submit"
          disabled={submitting}
          className="mt-1 w-full min-h-[44px] px-5 py-2.5 rounded-control bg-ink text-surface font-label text-label hover:bg-ink/90 transition-colors duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage focus-visible:ring-offset-2 focus-visible:ring-offset-surface disabled:bg-sunken disabled:text-ink-secondary disabled:border disabled:border-border disabled:cursor-not-allowed"
        >
          {submitting ? 'Sending link…' : 'Send reset link'}
        </button>
      </form>
    </AuthLayout>
  );
}
