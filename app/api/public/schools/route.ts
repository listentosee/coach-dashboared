import { NextRequest, NextResponse } from 'next/server'
import { apiHandler } from '@/lib/api/handler'
import { rejectPublicRateLimit } from '@/lib/api/public-rate-limit'
import { success, type ApiResponse } from '@/lib/api/response'
import { MondayClient } from '@/lib/integrations/monday'
import { readCredential } from '@/lib/secrets'
import { schoolSearchQuerySchema } from '@/lib/validation/school-lookup'

const headers = { 'Cache-Control': 'no-store' }

export const GET = apiHandler(async (request: NextRequest) => {
  const limited = rejectPublicRateLimit(request, 'school-lookup')
  if (limited) return limited

  const query = schoolSearchQuerySchema.safeParse(request.nextUrl.searchParams.get('q'))
  if (!query.success) {
    return NextResponse.json<ApiResponse<never>>({
      data: null,
      error: { code: 'VALIDATION_ERROR', message: 'Enter 3–60 characters to look up a school.' },
    }, { status: 422, headers })
  }

  try {
    const token = await readCredential('mondayApi', 'coach_app')
    const schools = await MondayClient.searchSchools(token, query.data)
    return NextResponse.json(success(schools), { headers })
  } catch {
    return NextResponse.json<ApiResponse<never>>({
      data: null,
      error: { code: 'SCHOOL_LOOKUP_FAILED', message: 'School lookup is unavailable.' },
    }, { status: 502, headers })
  }
})
