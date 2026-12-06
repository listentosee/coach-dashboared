'use client'

import React from 'react'
import { Info } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'

// Dark dashboard palette. The stock shadcn TooltipContent uses bg-primary (bright blue) with dark text.
const TOOLTIP_CONTENT_CLASS = 'max-w-xs border border-slate-600 bg-slate-800 text-slate-100 shadow-md'

type HintTooltipProps = {
  content?: React.ReactNode
  children: React.ReactNode
  side?: 'top' | 'right' | 'bottom' | 'left'
  /**
   * Set when the child is already focusable (a button or link). The wrapper then
   * stays out of the tab order and the child's focus opens the tooltip.
   */
  childFocusable?: boolean
  className?: string
}

/**
 * Hover and keyboard-focus tooltip built on the shadcn/Radix Tooltip.
 * The span wrapper carries the ref Radix needs (Badge does not forward refs)
 * and keeps tooltips working on disabled buttons.
 */
export function HintTooltip({ content, children, side = 'top', childFocusable = false, className }: HintTooltipProps) {
  if (!content) return <>{children}</>
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          tabIndex={childFocusable ? undefined : 0}
          className={cn(
            'inline-flex rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500',
            className,
          )}
        >
          {children}
        </span>
      </TooltipTrigger>
      <TooltipContent side={side} className={TOOLTIP_CONTENT_CLASS}>
        {content}
      </TooltipContent>
    </Tooltip>
  )
}

/** Small info icon that explains the element beside it. */
export function InfoHint({ content, label = 'More information' }: { content: React.ReactNode; label?: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={label}
          className="inline-flex items-center text-meta-muted hover:text-meta-light focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 rounded"
        >
          <Info className="h-4 w-4" />
        </button>
      </TooltipTrigger>
      <TooltipContent className={TOOLTIP_CONTENT_CLASS}>{content}</TooltipContent>
    </Tooltip>
  )
}
