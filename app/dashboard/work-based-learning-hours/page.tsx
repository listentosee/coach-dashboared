'use client';
import ActingAsBanner from '@/components/admin/ActingAsBanner';
import { WblReportView } from '@/components/game-platform/wbl/wbl-report-view';

export default function WorkBasedLearningHoursPage() {
  return <WblReportView banner={<ActingAsBanner />} />;
}
