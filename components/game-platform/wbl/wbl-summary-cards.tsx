'use client';
import React from 'react';
import { CountStrip } from '@/components/dashboard/page-toolbar';
import type { WblSummary } from '@/lib/integrations/game-platform/work-based-learning-hours';
import { WBL_HINTS } from './wbl-hints';

const h = (m: number) => (Math.round((m / 60) * 10) / 10).toFixed(1);

export function WblSummaryCards({ summary }: { summary: WblSummary }) {
  return (
    <CountStrip
      items={[
        { label: 'Total Hours', value: h(summary.totalMinutes), hint: WBL_HINTS.totalHours },
        { label: 'ODL Hours', value: h(summary.odlMinutes), hint: WBL_HINTS.odlHours },
        { label: 'Flash CTF Hours', value: h(summary.ctfMinutes), hint: WBL_HINTS.ctfHours },
        { label: 'Avg Hours / Student', value: h(summary.avgMinutes), hint: WBL_HINTS.avgHours },
        { label: 'Students', value: String(summary.studentCount), hint: WBL_HINTS.students },
      ]}
    />
  );
}
