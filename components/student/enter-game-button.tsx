import React from 'react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

export function EnterGameButton({ size, className }: { size?: 'sm' | 'default'; className?: string } = {}) {
  return (
    <Button asChild size={size} className={cn('bg-sky-400 text-slate-950 hover:bg-sky-300 focus-visible:ring-sky-300', className)}>
      <a href="/api/game-platform/saml/launch">Enter the game</a>
    </Button>
  );
}
