"use client"

import React, { useMemo, useState } from 'react'
import { Input } from '@/components/ui/input'
import type { CoachPickerOption } from '@/lib/messaging/coach-announcement'

type CoachRecipientPickerProps = {
  /** Enabled coaches; null when the list could not be loaded. */
  coaches: CoachPickerOption[] | null
  /** Picked coach IDs; null means all enabled coaches. */
  value: string[] | null
  onChange: (value: string[] | null) => void
  disabled?: boolean
}

export function CoachRecipientPicker({ coaches, value, onChange, disabled = false }: CoachRecipientPickerProps) {
  const [search, setSearch] = useState('')
  const picked = useMemo(() => new Set(value ?? []), [value])
  const term = search.trim().toLowerCase()
  const visible = (coaches ?? []).filter((coach) =>
    !term || [coach.name, coach.email, coach.headCoachName].some((text) => text?.toLowerCase().includes(term)))

  const toggle = (id: string) => {
    const current = value ?? []
    onChange(picked.has(id) ? current.filter((other) => other !== id) : [...current, id])
  }

  return (
    <fieldset className="space-y-2">
      <legend className="mb-2 text-sm font-medium text-slate-200">Recipients</legend>
      <div className="flex flex-wrap gap-x-6 gap-y-2">
        <label className="flex items-center gap-2 text-sm text-slate-200">
          <input type="radio" name="coach-recipients" checked={value === null} disabled={disabled} onChange={() => onChange(null)} />
          All enabled coaches
        </label>
        <label className="flex items-center gap-2 text-sm text-slate-200">
          <input type="radio" name="coach-recipients" checked={value !== null} disabled={disabled} onChange={() => onChange([])} />
          Pick coaches
        </label>
      </div>

      {value !== null && coaches === null && (
        <p role="alert" className="text-sm text-yellow-300">The coach list could not be loaded. Reload the page to pick coaches.</p>
      )}

      {value !== null && coaches !== null && (
        <div className="space-y-2 rounded-md border border-slate-700 bg-slate-800/40 p-3">
          <div className="flex items-center gap-3">
            <Input
              type="search"
              aria-label="Search coaches"
              placeholder="Search coaches"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
            <span className="shrink-0 text-xs text-slate-400">{value.length} selected</span>
          </div>
          <div className="max-h-64 space-y-1 overflow-y-auto">
            {visible.length === 0 && <p className="text-sm text-slate-400">No coaches match.</p>}
            {visible.map((coach) => (
              <label key={coach.id} className="flex items-center gap-2 rounded px-1 py-1 text-sm text-slate-200 hover:bg-slate-700/40">
                <input type="checkbox" checked={picked.has(coach.id)} disabled={disabled} onChange={() => toggle(coach.id)} />
                <span>{coach.name}</span>{' '}
                {coach.headCoachName && <span className="text-xs text-cyan-300">Assistant to {coach.headCoachName}</span>}{' '}
                {coach.email && coach.email !== coach.name && <span className="truncate text-xs text-slate-400">{coach.email}</span>}
              </label>
            ))}
          </div>
        </div>
      )}
    </fieldset>
  )
}
