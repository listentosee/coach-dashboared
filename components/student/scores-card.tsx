import React from 'react';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import type { StudentScores } from '@/lib/students/scores';

const activityDate = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeZone: 'UTC' });
const number = new Intl.NumberFormat('en');

export function ScoresCard({ scores }: { scores: StudentScores }) {
  return (
    <Card className="border-slate-700 bg-slate-900 text-slate-100">
      <CardHeader className="p-5">
        <h2 className="text-base font-semibold">Scores</h2>
      </CardHeader>
      <CardContent className="space-y-1 px-5 pb-5 text-sm text-slate-300">
        {scores.state === 'not_linked' && <p>Your scores appear here after you enter the game.</p>}
        {scores.state === 'unavailable' && <p>Scores are temporarily unavailable.</p>}
        {scores.state === 'linked' && (
          <>
            <p className="text-2xl font-semibold text-slate-100">
              {`${number.format(scores.points)} ${scores.points === 1 ? 'point' : 'points'}`}
            </p>
            <p>{`${number.format(scores.challenges)} ${scores.challenges === 1 ? 'challenge' : 'challenges'} solved`}</p>
            {scores.lastActivity && <p>{`Last activity ${activityDate.format(new Date(scores.lastActivity))}`}</p>}
            {(scores.points > 0 || scores.challenges > 0) && <p className="text-xs text-slate-400">Includes Flash CTF.</p>}
          </>
        )}
      </CardContent>
    </Card>
  );
}
