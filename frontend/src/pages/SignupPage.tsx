import { AlertCircle, CheckCircle2, Eye, EyeOff } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { AuthLayout } from '../components/AuthLayout';
import { useAuth } from '../context/AuthContext';

export function SignupPage() {
  const navigate = useNavigate();
  const { signUp } = useAuth();

  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [verificationSentTo, setVerificationSentTo] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!fullName.trim()) {
      setError('Please enter your full name.');
      return;
    }

    if (!email.trim()) {
      setError('Please enter a valid email address.');
      return;
    }

    if (password.length < 8) {
      setError('Password must be at least 8 characters long.');
      return;
    }

    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    setSubmitting(true);
    const result = await signUp({ fullName, email, password });
    setSubmitting(false);

    if (result.error) {
      setError(result.error);
      return;
    }

    if (result.needsEmailVerification) {
      setVerificationSentTo(email.trim());
      return;
    }

    navigate('/', { replace: true });
  };

  if (verificationSentTo) {
    return (
      <AuthLayout
        title="Check your email"
        subtitle="One step left to verify your account."
        footer={
          <p>
            Already verified?{' '}
            <Link
              to="/login"
              className="font-label text-ink hover:text-sage-deep underline underline-offset-4 transition-colors duration-state-change"
            >
              Sign in
            </Link>
          </p>
        }
      >
        <div
          role="status"
          className="p-4 rounded-control bg-sage-tint/70 border border-sage/30 flex items-start gap-3"
        >
          <CheckCircle2 className="w-5 h-5 text-sage-deep shrink-0 mt-0.5" strokeWidth={1.75} />
          <div className="flex flex-col gap-1.5">
            <p className="font-body text-body-medium text-ink">Verification email sent</p>
            <p className="font-body text-body text-ink-secondary text-pretty">
              We sent a verification link to <span className="text-ink">{verificationSentTo}</span>. Open the link in your inbox to confirm your email and sign in.
            </p>
          </div>
        </div>

        <Link
          to="/login"
          className="w-full min-h-[44px] px-5 py-2.5 rounded-control border border-ink text-ink bg-surface font-label text-label inline-flex items-center justify-center hover:bg-sunken transition-colors duration-state-change"
        >
          Return to sign in
        </Link>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout
      title="Create your account"
      subtitle="Begin preparing your digital continuity vault."
      footer={
        <p>
          Already have an account?{' '}
          <Link
            to="/login"
            className="font-label text-ink hover:text-sage-deep underline underline-offset-4 transition-colors duration-state-change"
          >
            Sign in
          </Link>
        </p>
      }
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
          <label htmlFor="signup-name" className="font-label text-label text-ink">
            Full name
          </label>
          <input
            id="signup-name"
            type="text"
            autoComplete="name"
            required
            value={fullName}
            onChange={(e) => setFullName(e.target.value)}
            placeholder="e.g. Aarav Mehta"
            className="w-full min-h-[44px] px-3.5 py-2.5 rounded-control bg-surface border border-border font-body text-body text-ink placeholder:text-ink-tertiary focus:outline-none focus:border-sage focus:ring-2 focus:ring-sage/30"
          />
        </div>

        <div className="flex flex-col gap-sm">
          <label htmlFor="signup-email" className="font-label text-label text-ink">
            Email address
          </label>
          <input
            id="signup-email"
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@example.com"
            className="w-full min-h-[44px] px-3.5 py-2.5 rounded-control bg-surface border border-border font-body text-body text-ink placeholder:text-ink-tertiary focus:outline-none focus:border-sage focus:ring-2 focus:ring-sage/30"
          />
        </div>

        <div className="flex flex-col gap-sm">
          <label htmlFor="signup-password" className="font-label text-label text-ink">
            Password
          </label>
          <div className="relative">
            <input
              id="signup-password"
              type={showPassword ? 'text' : 'password'}
              autoComplete="new-password"
              required
              minLength={8}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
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
          <label htmlFor="signup-confirm" className="font-label text-label text-ink">
            Confirm password
          </label>
          <input
            id="signup-confirm"
            type={showPassword ? 'text' : 'password'}
            autoComplete="new-password"
            required
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            placeholder="Re-enter your password"
            className="w-full min-h-[44px] px-3.5 py-2.5 rounded-control bg-surface border border-border font-body text-body text-ink placeholder:text-ink-tertiary focus:outline-none focus:border-sage focus:ring-2 focus:ring-sage/30"
          />
        </div>

        <button
          type="submit"
          disabled={submitting}
          className="mt-2 w-full min-h-[44px] px-5 py-2.5 rounded-control bg-ink text-surface font-label text-label hover:bg-ink/90 transition-colors duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage focus-visible:ring-offset-2 focus-visible:ring-offset-surface disabled:bg-sunken disabled:text-ink-secondary disabled:border disabled:border-border disabled:cursor-not-allowed"
        >
          {submitting ? 'Creating account…' : 'Create account'}
        </button>
      </form>
    </AuthLayout>
  );
}
