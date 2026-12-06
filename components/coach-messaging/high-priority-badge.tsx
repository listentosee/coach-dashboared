import React from 'react'
import { cn } from '@/lib/utils'

// Marks a message its sender flagged as high priority (messages.high_priority).
export function HighPriorityBadge({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center rounded-full bg-red-500/20 px-1.5 py-0.5 text-[10px] font-medium text-red-300',
        className,
      )}
    >
      High priority
    </span>
  )
}
