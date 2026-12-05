import React from 'react';
import { Card, CardContent, CardHeader } from '@/components/ui/card';

export function ScoresCard() {
  return (
    <Card className="border-slate-700 bg-slate-900 text-slate-100">
      <CardHeader className="p-5">
        <h2 className="text-base font-semibold">Scores</h2>
      </CardHeader>
      <CardContent className="px-5 pb-5 text-sm text-slate-300">
        <p>Scores coming soon</p>
      </CardContent>
    </Card>
  );
}
