'use client'

import React from 'react'
import { HintTooltip } from '@/components/dashboard/hint-tooltip'
import { cn } from '@/lib/utils'

/** Secondary toolbar button style for the dark dashboard surfaces. */
export const TOOLBAR_BUTTON_CLASS =
  'h-8 gap-1.5 border border-meta-border bg-meta-card text-meta-light hover:bg-meta-accent hover:text-white'

/** One row at the top of a listing page: title (and optional info) left, actions right. */
export function PageToolbar({
  title,
  info,
  actions,
}: {
  title: string
  info?: React.ReactNode
  actions?: React.ReactNode
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex items-center gap-2">
        <h1 className="text-2xl font-bold text-meta-light">{title}</h1>
        {info}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  )
}

export type CountChip = {
  label: string
  value: React.ReactNode
  valueClassName?: string
  hint?: string
}

/** Single-row strip of counts. Chips with a hint open a tooltip on hover or keyboard focus. */
export function CountStrip({ items, className }: { items: CountChip[]; className?: string }) {
  return (
    <div className={cn('flex flex-wrap items-center gap-2', className)}>
      {items.map((item) => {
        const chip = (
          <span className="inline-flex items-baseline gap-1.5 rounded-md border border-meta-border bg-meta-card px-2.5 py-1 text-xs text-meta-muted">
            {item.label}
            <span className={cn('text-sm font-semibold text-meta-light', item.valueClassName)}>{item.value}</span>
          </span>
        )
        return (
          <HintTooltip key={item.label} content={item.hint} className="rounded-md">
            {chip}
          </HintTooltip>
        )
      })}
    </div>
  )
}
