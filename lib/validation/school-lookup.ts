import { z } from 'zod'

export const schoolSearchQuerySchema = z.string().trim().min(3).max(60)
export const mondaySchoolIdSchema = z.string().regex(/^\d{1,20}$/)

export interface SchoolLookupMatch {
  id: string
  name: string
  street: string
  city: string
  zip: string
  district: string
}
