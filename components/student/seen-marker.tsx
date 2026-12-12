'use client';

import React, { useEffect, useRef } from 'react';

/** Reports an announcement once its heading is on screen, at page load or after scrolling. */
export function SeenMarker({ announcementId, children }: {
  announcementId: string;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const heading = ref.current;
    if (!heading) return;
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      // A failed report is retried on the next visit; the student never sees it.
      void fetch('/api/student/announcements/seen', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ announcementId }),
        keepalive: true,
      }).catch(() => undefined);
      // Subpixel layout can keep a fully visible heading just under a ratio of 1.
    }, { threshold: 0.9 });
    observer.observe(heading);
    return () => observer.disconnect();
  }, [announcementId]);

  return <div ref={ref} className="space-y-2">{children}</div>;
}
