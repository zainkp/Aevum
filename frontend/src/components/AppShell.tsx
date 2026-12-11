import { useState, type ReactNode } from 'react';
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

  return (
    <div className="min-h-screen bg-canvas flex">
      <Sidebar mobileOpen={mobileNavOpen} onCloseMobile={() => setMobileNavOpen(false)} />

      <div className="flex-1 lg:ml-[264px] min-w-0 flex flex-col">
        <Topbar title={title} onOpenMobileNav={() => setMobileNavOpen(true)} />
        <main className={mainClassName}>{children}</main>
        {footer}
      </div>
    </div>
  );
}
