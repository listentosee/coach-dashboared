import { z } from 'zod';
import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { NextRequest, NextResponse } from 'next/server'
import { createServerClient } from '@/lib/supabase/server'
import { findEmailConflicts, normalizeEmail } from '@/lib/validation/email-uniqueness'

const duplicateCheckSchema = z.object({
  rows: z.array(z.object({
    rowIndex: z.number().finite(),
    email_school: z.string().nullish(),
    email_personal: z.string().nullish(),
    competitor_id: z.string().nullish(),
  })).default([]),
})

type ConflictType = 'in_system' | 'in_file'

export const POST = apiHandler(async (req: NextRequest) => {
  try {
    const supabase = createServerClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) throw new AuthError('NOT_AUTHENTICATED')

    const { data: profile } = await supabase.from('profiles').select('role').eq('id', user.id).single()
    if ((profile as any)?.role === 'admin') {
      return apiError('FORBIDDEN', "Bulk import duplicate check is available to coaches only", 403)
    }

    const { rows } = duplicateCheckSchema.parse(await req.json().catch(() => ({})))
    if (!rows.length) {
      return NextResponse.json(success({ conflicts: [] }))
    }

    const emailOccurrences = new Map<string, Array<{
      rowIndex: number
      column: 'email_school' | 'email_personal'
      competitorId?: string | null
    }>>()

    for (const row of rows) {
      const index = Number.isFinite(row.rowIndex) ? Number(row.rowIndex) : null
      if (index === null || index < 0) continue

      const school = normalizeEmail(row.email_school)
      const personal = normalizeEmail(row.email_personal)

      if (school) {
        const list = emailOccurrences.get(school) || []
        list.push({ rowIndex: index, column: 'email_school', competitorId: row.competitor_id })
        emailOccurrences.set(school, list)
      }

      if (personal) {
        const list = emailOccurrences.get(personal) || []
        list.push({ rowIndex: index, column: 'email_personal', competitorId: row.competitor_id })
        emailOccurrences.set(personal, list)
      }
    }

    if (!emailOccurrences.size) {
      return NextResponse.json(success({ conflicts: [] }))
    }

    const uniqueEmails = Array.from(emailOccurrences.keys())

    const conflictResult = await findEmailConflicts({
      supabase,
      emails: uniqueEmails,
    })

    const conflictsByEmail = new Map<string, typeof conflictResult.conflicts>()
    for (const email of uniqueEmails) {
      conflictsByEmail.set(email, [])
    }
    for (const conflict of conflictResult.conflicts) {
      const email = conflict.email
      const list = conflictsByEmail.get(email)
      if (list) {
        list.push(conflict)
      } else {
        conflictsByEmail.set(email, [conflict])
      }
    }

    const responseConflicts: Array<{
      rowIndex: number
      column: 'email_school' | 'email_personal'
      email: string
      conflictTypes: ConflictType[]
      systemMatches?: Array<{
        source: string
        recordId: string
        coachId?: string | null
      }>
    }> = []

    for (const [email, occurrences] of emailOccurrences.entries()) {
      const systemMatches = conflictsByEmail.get(email) ?? []
      const rowIndices = new Set(occurrences.map((occurrence) => occurrence.rowIndex))

      for (const occurrence of occurrences) {
        const rowCompetitorId = (occurrence.competitorId || '').trim().toLowerCase()
        const filteredMatches = rowCompetitorId
          ? systemMatches.filter((match) => {
              const matchId = (match.recordId || '').toLowerCase()
              const isCompetitorMatch = match.source === 'competitor_school' || match.source === 'competitor_personal'
              return !(isCompetitorMatch && matchId === rowCompetitorId)
            })
          : systemMatches
        const hasSystemConflict = filteredMatches.length > 0
        const hasInFileConflict = rowCompetitorId
          ? rowIndices.size > 1
          : occurrences.length > 1
        if (!hasSystemConflict && !hasInFileConflict) continue
        const conflictTypes: ConflictType[] = []
        if (hasSystemConflict) conflictTypes.push('in_system')
        if (hasInFileConflict) conflictTypes.push('in_file')
        responseConflicts.push({
          rowIndex: occurrence.rowIndex,
          column: occurrence.column,
          email,
          conflictTypes,
          systemMatches: hasSystemConflict
            ? filteredMatches.map(match => ({
                source: match.source,
                recordId: match.recordId,
                coachId: match.coachId ?? null,
              }))
            : undefined,
        })
      }
    }

    return NextResponse.json(success({ conflicts: responseConflicts }))
  } catch (error) {
    if (error instanceof ApiException || error instanceof z.ZodError) throw error;
    return apiError('INTERNAL_ERROR', "Internal server error", 500)
  }
});
