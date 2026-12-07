import React from 'react';
import { Info } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';

export function ApprovalBanner({ isApproved }: { isApproved: boolean }) {
  if (isApproved) return null;

  return (
    <Alert role="status" className="border-amber-500/40 bg-amber-950/50 text-amber-100 [&>svg]:text-amber-300">
      <Info aria-hidden="true" className="h-4 w-4" />
      <AlertDescription>
        Your registration is being reviewed. You can add students now. Profile and account links unlock when your registration is approved.
      </AlertDescription>
    </Alert>
  );
}
