import type { ReactNode } from 'react';

interface AppHeaderProps {
  children: ReactNode;
}

export function AppHeader({ children }: AppHeaderProps) {
  return (
    <header
      className="sticky top-0 z-10 border-b backdrop-blur transition-colors"
      style={{
        borderColor: 'var(--color-border)',
        backgroundColor: 'color-mix(in srgb, var(--color-bg) 92%, transparent)',
        padding: 'var(--space-2) var(--space-4)',
      }}
    >
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2">
        {children}
      </div>
    </header>
  );
}
