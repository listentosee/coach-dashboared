'use client';

import dynamic from 'next/dynamic';
import type { SchoolMapPoint } from './school-distribution-map-inner';

// Leaflet references `window` when its module is evaluated, which crashes
// server-side rendering. Load the map only in the browser.
const SchoolDistributionMapInner = dynamic(() => import('./school-distribution-map-inner'), {
  ssr: false,
  loading: () => (
    <div
      className="rounded border border-meta-border/50 bg-meta-dark/30"
      style={{ height: 420, width: '100%' }}
    />
  ),
});

export function SchoolDistributionMap({ points }: { points: SchoolMapPoint[] }) {
  if (!points.length) {
    return (
      <div className="rounded border border-dashed border-meta-border/60 bg-meta-dark/30 p-6 text-sm text-meta-muted">
        No geocoded schools found yet.
      </div>
    );
  }

  return <SchoolDistributionMapInner points={points} />;
}
