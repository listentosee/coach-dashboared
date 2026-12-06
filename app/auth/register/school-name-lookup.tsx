import React, { useEffect, useState, type KeyboardEvent } from 'react'
import type { UseFormRegisterReturn } from 'react-hook-form'
import { Input } from '@/components/ui/input'
import type { ApiResponse } from '@/lib/api/response'
import { schoolSearchQuerySchema, type SchoolLookupMatch } from '@/lib/validation/school-lookup'

interface SchoolNameLookupProps {
  className: string
  field: UseFormRegisterReturn<'school.name'>
  onEdit: () => void
  onPick: (school: SchoolLookupMatch) => void
}

const listId = 'registration-school-matches'

export function SchoolNameLookup({ className, field, onEdit, onPick }: SchoolNameLookupProps) {
  const [input, setInput] = useState('')
  const [open, setOpen] = useState(false)
  const [matches, setMatches] = useState<SchoolLookupMatch[]>([])
  const [active, setActive] = useState(-1)
  const expanded = open && matches.length > 0

  useEffect(() => {
    const query = schoolSearchQuerySchema.safeParse(input)
    if (!open || !query.success) return

    const controller = new AbortController()
    const timeout = setTimeout(async () => {
      try {
        const params = new URLSearchParams({ q: query.data })
        const response = await fetch('/api/public/schools?' + params, { signal: controller.signal })
        if (!response.ok) return
        const result: ApiResponse<SchoolLookupMatch[]> = await response.json()
        if (!controller.signal.aborted) setMatches(result.data ?? [])
      } catch {
        // The form also accepts a school entered by hand.
      }
    }, 300)

    return () => {
      clearTimeout(timeout)
      controller.abort()
    }
  }, [input, open])

  function dismiss() {
    setOpen(false)
    setActive(-1)
    setMatches([])
  }

  function choose(school: SchoolLookupMatch) {
    onPick(school)
    setInput('')
    dismiss()
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Escape' && open) {
      event.preventDefault()
      dismiss()
    } else if (expanded && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault()
      const step = event.key === 'ArrowDown' ? 1 : -1
      setActive(index => {
        if (index < 0) return step > 0 ? 0 : matches.length - 1
        return (index + step + matches.length) % matches.length
      })
    } else if (expanded && event.key === 'Enter' && matches[active]) {
      event.preventDefault()
      choose(matches[active])
    }
  }

  return (
    <div className="relative">
      <Input
        {...field}
        id="school.name"
        autoComplete="off"
        className={className}
        maxLength={200}
        required
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={expanded}
        aria-controls={expanded ? listId : undefined}
        aria-activedescendant={expanded && active >= 0 ? listId + '-' + active : undefined}
        onFocus={() => setOpen(true)}
        onBlur={event => {
          void field.onBlur(event)
          dismiss()
        }}
        onChange={event => {
          void field.onChange(event)
          onEdit()
          setInput(event.target.value)
          setMatches([])
          setActive(-1)
          setOpen(true)
        }}
        onKeyDown={onKeyDown}
      />
      {expanded && (
        <ul id={listId} role="listbox" aria-label="Matching schools"
          className="absolute z-10 mt-1 max-h-64 w-full overflow-auto rounded-md border border-slate-600 bg-slate-900 p-1 shadow-lg">
          {matches.map((school, index) => (
            <li
              key={school.id}
              id={listId + '-' + index}
              role="option"
              aria-selected={index === active}
              className="cursor-pointer rounded px-3 py-2 text-sm text-slate-50 hover:bg-slate-700 aria-selected:bg-slate-700"
              onMouseDown={event => event.preventDefault()}
              onClick={() => choose(school)}
            >
              {school.name}
              {school.city && <span className="ml-2 text-xs text-slate-300">{school.city}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
