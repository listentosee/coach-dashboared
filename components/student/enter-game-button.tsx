import React from 'react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

export function EnterGameButton({ size, className }: { size?: 'sm' | 'default'; className?: string } = {}) {
  return (
    <Button asChild size={size} className={cn('bg-sky-400 text-slate-950 hover:bg-sky-300 focus-visible:ring-sky-300', className)}>
      {/* A new tab keeps the dashboard open; noopener leaves the game tab no handle back to it. */}
      <a
        href="/api/game-platform/saml/launch"
        target="_blank"
        rel="noopener noreferrer"
        aria-label="Enter the game (opens in a new tab)"
      >
        Enter the game
      </a>
    </Button>
  );
}
