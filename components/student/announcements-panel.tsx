import React from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkBreaks from 'remark-breaks';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { SeenMarker } from '@/components/student/seen-marker';
import type { StudentAnnouncement } from '@/lib/students/announcements';

const publishedDate = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeZone: 'UTC' });

export function AnnouncementsPanel({ items, unavailable = false }: {
  items: readonly StudentAnnouncement[];
  unavailable?: boolean;
}) {
  return (
    <section aria-labelledby="student-announcements">
      <Card className="flex h-80 flex-col border-slate-700 bg-slate-900 text-slate-100">
        <CardHeader className="p-5">
          <h2 id="student-announcements" className="text-base font-semibold">Announcements</h2>
        </CardHeader>
        <CardContent
          className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 pb-5 text-sm text-slate-300"
          tabIndex={0}
        >
          {unavailable && <p>Announcements are temporarily unavailable.</p>}
          {!unavailable && items.length === 0 && <p>No announcements yet.</p>}
          {items.map((item) => (
            <article key={item.id} className="space-y-2 border-slate-700 first:border-0 [&:not(:first-child)]:border-t [&:not(:first-child)]:pt-4">
              <SeenMarker announcementId={item.id}>
                <h3 className="break-words font-semibold text-slate-100">{item.subject}</h3>
                <time dateTime={item.published_at} className="block text-xs text-slate-400">
                  {publishedDate.format(new Date(item.published_at))}
                </time>
              </SeenMarker>
              <div className="markdown-body overflow-x-auto break-words">
                <ReactMarkdown remarkPlugins={[remarkGfm, remarkBreaks]}>{item.body_markdown}</ReactMarkdown>
              </div>
            </article>
          ))}
        </CardContent>
      </Card>
    </section>
  );
}
