import React from 'react';
import { Button } from '@/components/ui/button';

export function EnterGameButton() {
  return (
    <Button asChild className="bg-sky-400 text-slate-950 hover:bg-sky-300 focus-visible:ring-sky-300">
      <a href="/api/game-platform/saml/launch">Enter the game</a>
    </Button>
  );
}
