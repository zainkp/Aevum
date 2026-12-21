import { AlertCircle, X } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useVault } from '../context/VaultContext';
import { useWallet } from '../context/WalletContext';
import { Sidebar } from './Sidebar';
import { Topbar } from './Topbar';

interface AppShellProps {
  title: string;
  children: ReactNode;
  footer?: ReactNode;
  mainClassName?: string;
}

export function AppShell({
  title,
  children,
  footer,
  mainClassName = 'px-4 sm:px-8 lg:px-[56px] py-8 lg:py-[56px] flex-1',
}: AppShellProps) {
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const { error: walletError, clearError: clearWalletError } = useWallet();
  const { onChainError, clearOnChainError } = useVault();

  const activeAlert = walletError
    ? { title: 'Wallet notice', message: walletError, onDismiss: clearWalletError }
    : onChainError
      ? { title: 'On-chain notice', message: onChainError, onDismiss: clearOnChainError }
      : null;

  return (
    <div className="min-h-screen bg-canvas flex">
      <Sidebar mobileOpen={mobileNavOpen} onCloseMobile={() => setMobileNavOpen(false)} />

      <div className="flex-1 lg:ml-[264px] min-w-0 flex flex-col">
        <Topbar title={title} onOpenMobileNav={() => setMobileNavOpen(true)} />

        {activeAlert && (
          <div
            role="alert"
            aria-live="assertive"
            className="animate-toast-in fixed top-[92px] right-4 sm:right-8 lg:right-[56px] z-30 w-[calc(100%-2rem)] max-w-[420px] bg-surface border border-clay/45 rounded-card p-4 shadow-card flex items-start justify-between gap-3"
          >
            <div className="flex items-start gap-2.5 min-w-0">
              <AlertCircle className="w-4 h-4 text-clay shrink-0 mt-0.5" strokeWidth={1.75} />
              <div className="min-w-0">
                <p className="font-caption text-caption uppercase text-clay">
                  {activeAlert.title}
                </p>
                <p className="font-body text-label text-ink mt-0.5 text-pretty">
                  {activeAlert.message}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={activeAlert.onDismiss}
              aria-label="Dismiss alert"
              className="w-11 h-11 -mr-2 -mt-2 rounded-control inline-flex items-center justify-center text-ink-secondary hover:text-ink hover:bg-sunken transition-colors duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage shrink-0"
            >
              <X className="w-4 h-4" strokeWidth={1.75} />
            </button>
          </div>
        )}

        <main className={mainClassName}>{children}</main>
        {footer}
      </div>
    </div>
  );
}
