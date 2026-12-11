import { AlertCircle } from 'lucide-react';
import type { ReactNode } from 'react';
import { useAuth } from '../context/AuthContext';
import { OpenDialMark } from './DialMark';

interface AuthLayoutProps {
  title: string;
  subtitle: string;
  children: ReactNode;
  footer?: ReactNode;
}

export function AuthLayout({ title, subtitle, children, footer }: AuthLayoutProps) {
  const { isConfigured } = useAuth();

  return (
    <div className="min-h-screen bg-canvas flex flex-col justify-center px-4 sm:px-8 py-12">
      <div className="w-full max-w-[440px] mx-auto flex flex-col gap-lg">
        {/* Brand Header */}
        <div className="flex flex-col items-center text-center gap-3">
          <div className="inline-flex items-center gap-3">
            <OpenDialMark size={28} />
            <span className="font-title text-section-title text-ink tracking-tight">Aevum</span>
          </div>
          <p className="font-caption text-caption uppercase text-ink-secondary">
            Digital Continuity Vault
          </p>
        </div>

        {/* Main Auth Card */}
        <main className="bg-surface border border-border rounded-card p-6 sm:p-card shadow-card flex flex-col gap-lg">
          <div className="flex flex-col gap-1.5">
            <h1 className="font-title text-[28px] leading-[36px] tracking-[-0.01em] text-ink">
              {title}
            </h1>
            <p className="font-body text-body text-ink-secondary text-pretty">{subtitle}</p>
          </div>

          {!isConfigured && (
            <div
              role="status"
              className="p-3.5 rounded-control bg-amber-tint/70 border border-border flex items-start gap-2.5"
            >
              <AlertCircle className="w-4 h-4 text-amber shrink-0 mt-0.5" strokeWidth={1.75} />
              <p className="font-body text-label text-ink text-pretty">
                Supabase credentials are not configured yet. Add{' '}
                <code className="font-mono text-[13px] bg-surface px-1 py-0.5 rounded border border-border">
                  VITE_SUPABASE_URL
                </code>{' '}
                and{' '}
                <code className="font-mono text-[13px] bg-surface px-1 py-0.5 rounded border border-border">
                  VITE_SUPABASE_ANON_KEY
                </code>{' '}
                to <code className="font-mono text-[13px]">frontend/.env</code>.
              </p>
            </div>
          )}

          {children}
        </main>

        {footer && (
          <div className="text-center font-body text-label text-ink-secondary">{footer}</div>
        )}
      </div>
    </div>
  );
}
