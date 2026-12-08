import { resolveActingRoster } from '@/lib/coaches/acting-roster';
import { z } from 'zod';
import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { NextRequest, NextResponse } from 'next/server'
import { createServerClient } from '@/lib/supabase/server'
import { ALLOWED_DIVISIONS, ALLOWED_ETHNICITIES, ALLOWED_GENDERS, ALLOWED_GRADES, ALLOWED_LEVELS_OF_TECHNOLOGY, ALLOWED_RACES, ALLOWED_PROGRAM_TRACKS } from '@/lib/constants/enums'
import { normalizeEnumValue, normalizeGrade, normalizeProgramTrack } from '@/lib/utils/import-normalize'
import { deriveDivisionFromGrade } from '@/lib/utils/competitor-division'
import { AuditLogger } from '@/lib/audit/audit-logger';
import { logger } from '@/lib/logging/safe-logger';
import { assertEmailsUnique, EmailConflictError } from '@/lib/validation/email-uniqueness';
import { enqueueJob } from '@/lib/jobs/queue';

const importSchema = z.object({
  rows: z.array(z.unknown()).default([]),
  onConflict: z.enum(['skip', 'update']).default('skip'),
  importMeta: z.object({
    fileName: z.string().optional(),
    fileType: z.string().optional(),
    columnMapping: z.record(z.string().nullable()).optional(),
  }).optional(),
})

const optionalColumn = z.string().nullish()
const importRowSchema = z.object({
  competitor_id: optionalColumn,
  first_name: optionalColumn,
  last_name: optionalColumn,
  is_18_or_over: z.union([z.string(), z.boolean()]).nullish(),
  grade: optionalColumn,
  email_school: optionalColumn,
  email_personal: optionalColumn,
  parent_name: optionalColumn,
  parent_email: optionalColumn,
  division: optionalColumn,
  gender: optionalColumn,
  race: optionalColumn,
  ethnicity: optionalColumn,
  level_of_technology: optionalColumn,
  years_competing: z.union([z.string(), z.number()]).nullish(),
  program_track: optionalColumn,
})

function parseBoolean(input: any): boolean | null {
  if (typeof input === 'boolean') return input
  const v = String(input ?? '').trim().toLowerCase()
  if (!v) return null
  if (['y','yes','true','1'].includes(v)) return true
  if (['n','no','false','0'].includes(v)) return false
  return null
}

function isValidEmail(email?: string | null) {
  if (!email) return false
  const e = email.trim().toLowerCase()
  return /.+@.+\..+/.test(e)
}

function isValidUuid(value?: string | null) {
  if (!value) return false
  const v = value.trim()
  if (!v) return false
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v)
}

export const POST = apiHandler(async (req: NextRequest) => {
  try {
    const supabase = createServerClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) throw new AuthError('NOT_AUTHENTICATED')

    const roster = await resolveActingRoster(supabase, user.id, null)
    if (!roster.ok) return apiError('FORBIDDEN', 'Bulk import is available to coaches only', 403)

    const body = importSchema.parse(await req.json().catch(() => ({})))
    const { onConflict, rows: inputRows } = body
    if (inputRows.length === 0) return apiError('INVALID_REQUEST', "No rows provided", 400)

    const coachId = roster.ownerId

    let inserted = 0, updated = 0, skipped = 0, errors = 0, duplicates = 0
    const errorDetails: Array<{ row: number; error: string }> = []
    const autoOnboardIds: string[] = []
    const fieldCoverage: Record<string, number> = {}
    const statusCounts: Record<string, number> = {}

    // Enumerations (strict)
    const allowedDivisions = ALLOWED_DIVISIONS as readonly string[]
    const allowedGenders = ALLOWED_GENDERS as readonly string[]
    const allowedRaces = ALLOWED_RACES as readonly string[]
    const allowedEthnicities = ALLOWED_ETHNICITIES as readonly string[]
    const allowedLevels = ALLOWED_LEVELS_OF_TECHNOLOGY as readonly string[]
    const allowedGrades = ALLOWED_GRADES as readonly string[]

    for (let rowIndex = 0; rowIndex < inputRows.length; rowIndex++) {
      try {
        const raw = importRowSchema.parse(inputRows[rowIndex])
        const first_name = (raw.first_name || '').trim()
        const last_name = (raw.last_name || '').trim()
        const competitor_id = (raw.competitor_id || '').trim()
        let grade = normalizeGrade(raw.grade)
        const isAdult = parseBoolean(raw.is_18_or_over)
        const email_school = (raw.email_school || '').trim().toLowerCase()
        const email_personal = (raw.email_personal || '').trim().toLowerCase()
        const parent_name = (raw.parent_name || '').trim()
        const parent_email = (raw.parent_email || '').trim().toLowerCase()
        let division = normalizeEnumValue(raw.division)
        const gender = normalizeEnumValue(raw.gender)
        const race = normalizeEnumValue(raw.race)
        const ethnicity = normalizeEnumValue(raw.ethnicity)
        const level_of_technology = normalizeEnumValue(raw.level_of_technology)
        const years_competing_raw = typeof raw.years_competing === 'number' ? raw.years_competing : (raw.years_competing || '').toString().trim()
        const years_competing = years_competing_raw === '' ? null : Number.parseInt(String(years_competing_raw), 10)
        const rawProgramTrack = normalizeProgramTrack(raw.program_track)
        let program_track: string | null = null
        const derivedDivision = deriveDivisionFromGrade(grade, false)
        const defaultDivision = isAdult === true ? 'college' : derivedDivision
        if (!division && defaultDivision) {
          division = defaultDivision
        }
        if (!grade && division === 'college') {
          grade = 'college'
        }
        if (division === 'college') {
          if (rawProgramTrack === 'adult_ed') {
            program_track = 'adult_ed'
          } else if (rawProgramTrack === 'traditional') {
            program_track = 'traditional'
          } else if ((raw.program_track || '').trim() === '') {
            program_track = 'traditional'
          } else {
            throw new ApiException('INVALID_IMPORT_ROW', 'Invalid program track for college competitor')
          }
        }
        if (division !== 'college' && rawProgramTrack) {
          program_track = null
        }

        // Track field coverage for audit logging
        if (gender) fieldCoverage.gender = (fieldCoverage.gender ?? 0) + 1
        if (race) fieldCoverage.race = (fieldCoverage.race ?? 0) + 1
        if (ethnicity) fieldCoverage.ethnicity = (fieldCoverage.ethnicity ?? 0) + 1
        if (level_of_technology) fieldCoverage.level_of_technology = (fieldCoverage.level_of_technology ?? 0) + 1
        if (years_competing !== null && !Number.isNaN(years_competing)) fieldCoverage.years_competing = (fieldCoverage.years_competing ?? 0) + 1

        // Validate
        if (!first_name || !last_name || !grade || !division || isAdult === null) throw new ApiException('INVALID_IMPORT_ROW', 'Missing required fields')
        if (competitor_id && !isValidUuid(competitor_id)) throw new ApiException('INVALID_IMPORT_ROW', 'Competitor ID must be a valid UUID')
        if (!allowedGrades.includes(grade)) throw new ApiException('INVALID_IMPORT_ROW', 'Invalid grade')
        // School email is required for all participants
        if (!isValidEmail(email_school)) throw new ApiException('INVALID_IMPORT_ROW', 'School email is required and must be valid')
        // For minors: if parent name provided, parent email is required
        if (!isAdult) {
          if (parent_name && !isValidEmail(parent_email)) throw new ApiException('INVALID_IMPORT_ROW', 'Parent email is required and must be valid when parent name is provided')
          if (!parent_name && parent_email && !isValidEmail(parent_email)) throw new ApiException('INVALID_IMPORT_ROW', 'Parent email is invalid')
        }
        if (division && !allowedDivisions.includes(division)) throw new ApiException('INVALID_IMPORT_ROW', 'Invalid division')
        if (program_track && !ALLOWED_PROGRAM_TRACKS.includes(program_track as any)) throw new ApiException('INVALID_IMPORT_ROW', 'Invalid program_track')
        if (gender && !allowedGenders.includes(gender)) throw new ApiException('INVALID_IMPORT_ROW', 'Invalid gender')
        if (race && !allowedRaces.includes(race)) throw new ApiException('INVALID_IMPORT_ROW', 'Invalid race')
        if (ethnicity && !allowedEthnicities.includes(ethnicity)) throw new ApiException('INVALID_IMPORT_ROW', 'Invalid ethnicity')
        if (level_of_technology && !allowedLevels.includes(level_of_technology)) throw new ApiException('INVALID_IMPORT_ROW', 'Invalid level_of_technology')
        if (years_competing !== null && (Number.isNaN(years_competing) || years_competing! < 0 || years_competing! > 20)) throw new ApiException('INVALID_IMPORT_ROW', 'Invalid years_competing')

        // Duplicate check by coach + primary email (school or personal)
        const dedupeEmail = email_school || email_personal || parent_email || null
        let existingId: string | null = null
        if (competitor_id) {
          const { data: existing, error: existingError } = await supabase
            .from('competitors')
            .select('id, coach_id')
            .eq('id', competitor_id)
            .maybeSingle()
          if (existingError) throw existingError
          if (!existing) throw new ApiException('INVALID_IMPORT_ROW', 'Competitor ID not found')
          if (existing.coach_id !== coachId) throw new ApiException('INVALID_IMPORT_ROW', 'Competitor ID does not belong to this coach')
          existingId = existing.id || null
        } else if (dedupeEmail) {
          const { data: existing } = await supabase
            .from('competitors')
            .select('id, email_school, email_personal, coach_id')
            .eq('coach_id', coachId)
            .or(`email_school.eq.${dedupeEmail},email_personal.eq.${dedupeEmail}`)
            .limit(1)
            .maybeSingle()
          existingId = existing?.id || null
        }

        try {
          await assertEmailsUnique({
            supabase,
            emails: [email_school || null, email_personal || null],
            ignoreCompetitorIds: existingId ? [existingId] : [],
          });
        } catch (error) {
          if (error instanceof EmailConflictError) {
            duplicates++
            skipped++
            continue
          }
          throw error;
        }

        const forceUpdate = Boolean(competitor_id && existingId)
        if (existingId) {
          if (!forceUpdate && onConflict === 'skip') { skipped++; duplicates++; continue }
          const incomingParentEmail = parent_email ? String(parent_email).trim().toLowerCase() : null
          const { data: updatedRow, error: updErr } = await supabase
            .from('competitors')
            .update({
              first_name, last_name, grade,
              is_18_or_over: isAdult,
              email_school: email_school || null,
              email_personal: email_personal || null,
              parent_name: parent_name || null,
              parent_email: incomingParentEmail,
              division: division || null,
              program_track: program_track,
              gender: gender || null,
              race: race || null,
              ethnicity: ethnicity || null,
              level_of_technology: level_of_technology || null,
              years_competing: years_competing as number | null,
            })
            .eq('id', existingId)
            .eq('coach_id', coachId)
            .select('id, status, game_platform_id')
            .single()
          if (updErr) throw updErr
          const status = updatedRow.status ?? 'pending'
          statusCounts[status] = (statusCounts[status] ?? 0) + 1
          if (status === 'profile' && !updatedRow.game_platform_id) {
            autoOnboardIds.push(updatedRow.id)
          }
          updated++
          continue
        }

        const candidate = {
          coach_id: coachId,
          first_name, last_name, grade,
          is_18_or_over: isAdult,
          email_school: email_school || null,
          email_personal: email_personal || null,
          parent_name: parent_name || null,
          parent_email: parent_email || null,
          division: division || null,
          program_track: program_track,
          gender: gender || null,
          race: race || null,
          ethnicity: ethnicity || null,
          level_of_technology: level_of_technology || null,
          years_competing: years_competing as number | null,
        }

        const { data: insertedRow, error: insErr } = await supabase
          .from('competitors')
          .insert({
            ...candidate,
            is_active: true,
          })
          .select('id, status, game_platform_id')
          .single()
        if (insErr) throw insErr
        const status = insertedRow.status ?? 'pending'
        statusCounts[status] = (statusCounts[status] ?? 0) + 1
        if (insertedRow?.status === 'profile' && !insertedRow.game_platform_id) {
          autoOnboardIds.push(insertedRow.id)
        }
        inserted++
      } catch (e) {
        errors++
        const errorMsg = e instanceof z.ZodError ? 'Invalid row values'
          : e instanceof ApiException ? e.message : 'Could not import this row'
        errorDetails.push({ row: rowIndex + 1, error: errorMsg })
      }
    }

    // Log the bulk import operation for audit trail
    await AuditLogger.logBulkImport(supabase, {
      userId: user.id,
      coachId,
      rosterOwnerId: user.id !== roster.ownerId ? coachId : undefined,
      stats: { inserted, updated, skipped, errors },
      ...(roster.actor !== 'assistant' && { importMeta: body.importMeta }),
      fieldCoverage,
      statusBreakdown: statusCounts,
    });

    if (autoOnboardIds.length > 0) {
      try {
        await enqueueJob({
          taskType: 'game_platform_onboard_competitors',
          payload: {
            competitorIds: autoOnboardIds,
            coachId,
            ...(user.id !== coachId && { initiatedByUserId: user.id }),
            onlyActive: true,
            source: 'bulk_import',
          },
        });
      } catch (enqueueError) {
        logger.error('Failed to enqueue bulk import onboarding job');
      }
    }

    return NextResponse.json(success({
      inserted,
      updated,
      skipped,
      duplicates,
      errors,
      total: inputRows.length,
      errorDetails: errorDetails.slice(0, 10) // Limit to first 10 errors to avoid large responses
    }))
  } catch (e) {
    if (e instanceof ApiException || e instanceof z.ZodError) throw e;
    logger.error('Bulk import failed')
    return apiError('INTERNAL_ERROR', "Internal server error", 500)
  }
});
