import { describe, expect, it } from 'vitest'
import {
  buildRegistrationMeta,
  coachRegistrationSchema,
  experienceOptions,
  feeOptions,
  organizationOptions,
  registrationMetaV2Schema,
  registrationSchoolName,
} from './coach-registration'

const scholarshipChoice = 'Scholarship Requested (funds may not be available)'
const paymentChoice = 'Payment of $500 per coach will be made to IECF'
const school = {
  name: 'Fixture High School',
  street: '123 Example Street',
  city: 'Example City',
  state: 'CA',
  zip: '90001',
  district: 'Fixture District',
}
const organization = {
  name: 'Fixture Organization',
  street: '456 Sample Avenue',
  city: 'Example City',
  zip: '90002',
}
const scholarship = {
  amount: '$500 for 1 Coach',
  reason: 'Fixture reason',
  otherFunding: 'Fixture funding',
}
const schoolForm = {
  firstName: 'Fixture',
  lastName: 'Coach',
  email: ' FIXTURE@example.test ',
  mobileNumber: '',
  organizationType: organizationOptions[0],
  school,
  shipping: 'Organization Address',
  alternateAddress: '',
  participated: 'No',
  participationYears: [],
  experience: [experienceOptions[0]],
  feeOption: feeOptions[0],
  comments: '',
  allStudentsOver18: false,
  liveScanCompleted: true,
  mandatedReporterCompleted: true,
}
const organizationForm = {
  ...schoolForm,
  organizationType: organizationOptions[1],
  school: undefined,
  organization,
}
const scholarshipForm = {
  ...organizationForm,
  feeOption: feeOptions[1],
  paymentChoice: scholarshipChoice,
  scholarship,
}

describe('coach registration form v2', () => {
  it('requires the school fields only for CA Education', () => {
    expect(coachRegistrationSchema.safeParse(schoolForm).success).toBe(true)
    expect(coachRegistrationSchema.safeParse({ ...schoolForm, school: undefined }).success).toBe(false)
    for (const field of Object.keys(school)) {
      expect(coachRegistrationSchema.safeParse({
        ...schoolForm, school: { ...school, [field]: ' ' },
      }).success).toBe(false)
    }
    expect(coachRegistrationSchema.safeParse({
      ...schoolForm, school: { ...school, region: 'Fixture Region' },
    }).success).toBe(true)
  })

  it('preserves a selected numeric school ID in v2 and accepts existing records without it', () => {
    const selected = { ...schoolForm, school: { ...school, monday_school_id: '12345' } }
    const meta = buildRegistrationMeta(coachRegistrationSchema.parse(selected))
    expect(registrationMetaV2Schema.parse(meta).school?.monday_school_id).toBe('12345')
    expect(registrationMetaV2Schema.parse(buildRegistrationMeta(coachRegistrationSchema.parse(schoolForm))).school)
      .not.toHaveProperty('monday_school_id')
    for (const invalid of ['one', '12.34', 12345]) {
      expect(coachRegistrationSchema.safeParse({
        ...selected, school: { ...school, monday_school_id: invalid },
      }).success).toBe(false)
    }
  })

  it('requires the organization fields only for Other', () => {
    expect(coachRegistrationSchema.safeParse(organizationForm).success).toBe(true)
    expect(coachRegistrationSchema.safeParse({ ...organizationForm, organization: undefined }).success).toBe(false)
    for (const field of Object.keys(organization)) {
      expect(coachRegistrationSchema.safeParse({
        ...organizationForm, organization: { ...organization, [field]: '' },
      }).success).toBe(false)
    }
  })

  it('rejects answers from the hidden branch and unknown fields in each branch', () => {
    expect(coachRegistrationSchema.safeParse({ ...schoolForm, organization }).success).toBe(false)
    expect(coachRegistrationSchema.safeParse({ ...organizationForm, school }).success).toBe(false)
    expect(coachRegistrationSchema.safeParse({
      ...schoolForm, school: { ...school, organizationName: organization.name },
    }).success).toBe(false)
    expect(coachRegistrationSchema.safeParse({
      ...organizationForm, organization: { ...organization, district: school.district },
    }).success).toBe(false)
  })

  it('requires alternate mailing text only for Other shipping', () => {
    expect(coachRegistrationSchema.safeParse({ ...schoolForm, shipping: 'Other' }).success).toBe(false)
    expect(coachRegistrationSchema.safeParse({
      ...schoolForm, shipping: 'Other', alternateAddress: '  Alternate address  ',
    }).success).toBe(true)
    expect(coachRegistrationSchema.safeParse({
      ...schoolForm, alternateAddress: 'Hidden answer',
    }).success).toBe(false)
  })

  it('requires participation years only when participated is Yes and drops them when No', () => {
    expect(coachRegistrationSchema.safeParse({ ...schoolForm, participated: 'Yes' }).success).toBe(false)
    expect(coachRegistrationSchema.safeParse({
      ...schoolForm, participated: 'Yes', participationYears: ['2018', '2025'],
    }).success).toBe(true)
    expect(coachRegistrationSchema.safeParse({
      ...schoolForm, participated: 'Yes', participationYears: ['2017'],
    }).success).toBe(false)
    const values = coachRegistrationSchema.parse({ ...schoolForm, participationYears: ['2025'] })
    expect(buildRegistrationMeta(values)).not.toHaveProperty('participation_years')
  })

  it('requires both Live Scan and Mandated Reporter unless all students are over 18', () => {
    const issuePaths = (answers: object) => {
      const result = coachRegistrationSchema.safeParse({ ...schoolForm, ...answers })
      return result.success ? [] : result.error.issues.map(issue => issue.path.join('.'))
    }
    expect(issuePaths({ liveScanCompleted: false, mandatedReporterCompleted: false }))
      .toEqual(['liveScanCompleted', 'mandatedReporterCompleted'])
    expect(issuePaths({ liveScanCompleted: true, mandatedReporterCompleted: false })).toEqual(['mandatedReporterCompleted'])
    expect(issuePaths({ liveScanCompleted: false, mandatedReporterCompleted: true })).toEqual(['liveScanCompleted'])
    expect(issuePaths({ liveScanCompleted: true, mandatedReporterCompleted: true })).toEqual([])
    expect(issuePaths({ allStudentsOver18: true, liveScanCompleted: false, mandatedReporterCompleted: false })).toEqual([])
  })

  it('normalizes hidden Live Scan and Mandated Reporter answers to false', () => {
    const screeningAnswers = { liveScanCompleted: true, mandatedReporterCompleted: true }
    expect(coachRegistrationSchema.parse({ ...schoolForm, ...screeningAnswers }))
      .toMatchObject(screeningAnswers)
    const values = coachRegistrationSchema.parse({
      ...schoolForm, ...screeningAnswers, allStudentsOver18: true,
    })
    expect(values).toMatchObject({ liveScanCompleted: false, mandatedReporterCompleted: false })
    const meta = buildRegistrationMeta(values)
    expect(meta).toMatchObject({ all_students_over_18: true })
    expect(meta).not.toHaveProperty('live_scan_completed')
    expect(meta).not.toHaveProperty('mandated_reporter_completed')
  })

  it('requires payment choice only for fee-paying options', () => {
    for (const feeOption of feeOptions.slice(1)) {
      expect(coachRegistrationSchema.safeParse({ ...schoolForm, feeOption }).success).toBe(false)
      expect(coachRegistrationSchema.safeParse({ ...schoolForm, feeOption, paymentChoice }).success).toBe(true)
    }
    expect(coachRegistrationSchema.safeParse({ ...schoolForm, paymentChoice }).success).toBe(false)
  })

  it('requires amount, reason and other funding only for scholarship', () => {
    expect(coachRegistrationSchema.safeParse(scholarshipForm).success).toBe(true)
    expect(coachRegistrationSchema.safeParse({ ...scholarshipForm, scholarship: undefined }).success).toBe(false)
    for (const field of Object.keys(scholarship)) {
      expect(coachRegistrationSchema.safeParse({
        ...scholarshipForm, scholarship: { ...scholarship, [field]: '' },
      }).success).toBe(false)
    }
    expect(coachRegistrationSchema.safeParse({ ...scholarshipForm, paymentChoice }).success).toBe(false)
  })

  it('caps long answers at 1000 and short answers at 200', () => {
    const atLimit = {
      ...scholarshipForm,
      shipping: 'Other',
      alternateAddress: 'a'.repeat(1000),
      comments: 'c'.repeat(1000),
      scholarship: { ...scholarship, reason: 'r'.repeat(1000), otherFunding: 'f'.repeat(1000) },
      firstName: 'n'.repeat(200),
      organization: { ...organization, street: 's'.repeat(200) },
    }
    expect(coachRegistrationSchema.safeParse(atLimit).success).toBe(true)
    for (const field of ['alternateAddress', 'comments']) {
      expect(coachRegistrationSchema.safeParse({ ...atLimit, [field]: 'x'.repeat(1001) }).success).toBe(false)
    }
    for (const field of ['reason', 'otherFunding']) {
      expect(coachRegistrationSchema.safeParse({
        ...atLimit, scholarship: { ...scholarship, [field]: 'x'.repeat(1001) },
      }).success).toBe(false)
    }
    expect(coachRegistrationSchema.safeParse({ ...atLimit, firstName: 'x'.repeat(201) }).success).toBe(false)
    expect(coachRegistrationSchema.safeParse({
      ...atLimit, organization: { ...organization, street: 'x'.repeat(201) },
    }).success).toBe(false)
  })

  it('builds and parses the exact v2 meta shape for school and organization', () => {
    const schoolMeta = buildRegistrationMeta(coachRegistrationSchema.parse(schoolForm))
    expect(schoolMeta).toEqual({
      version: 2,
      school,
      shipping_address_choice: 'Organization Address',
      participated_before: false,
      experience: [experienceOptions[0]],
      all_students_over_18: false,
      fee_option: feeOptions[0],
      comments: '',
    })
    const orgMeta = buildRegistrationMeta(coachRegistrationSchema.parse({
      ...scholarshipForm,
      shipping: 'Other',
      alternateAddress: 'Fixture alternate address',
      participated: 'Yes',
      participationYears: ['2025'],
      allStudentsOver18: true,
      comments: 'Fixture comment',
    }))
    expect(orgMeta).toEqual({
      version: 2,
      organization,
      shipping_address_choice: 'Other',
      alternate_address: 'Fixture alternate address',
      participated_before: true,
      participation_years: ['2025'],
      experience: [experienceOptions[0]],
      all_students_over_18: true,
      fee_option: feeOptions[1],
      payment_choice: scholarshipChoice,
      scholarship: { amount: scholarship.amount, reason: scholarship.reason, other_funding: scholarship.otherFunding },
      comments: 'Fixture comment',
    })
    expect(registrationMetaV2Schema.parse(schoolMeta)).toEqual(schoolMeta)
    expect(registrationMetaV2Schema.parse(orgMeta)).toEqual(orgMeta)
    expect(registrationMetaV2Schema.safeParse({ ...schoolMeta, organization }).success).toBe(false)
    expect(registrationMetaV2Schema.safeParse({ ...orgMeta, scholarship: undefined }).success).toBe(false)
    expect(registrationMetaV2Schema.safeParse({ ...schoolMeta, version: 1 }).success).toBe(false)
  })

  it('derives the profile school name and preserves email normalization', () => {
    const schoolValues = coachRegistrationSchema.parse(schoolForm)
    const organizationValues = coachRegistrationSchema.parse(organizationForm)
    expect(registrationSchoolName(schoolValues)).toBe(school.name)
    expect(registrationSchoolName(organizationValues)).toBe(organization.name)
    expect(schoolValues.email).toBe('fixture@example.test')
  })
})

describe('assistant coach registration form', () => {
  const answers = {
    assistant: true, firstName: ' Fixture ', lastName: 'Assistant', email: 'ASSISTANT@EXAMPLE.INVALID',
    mobileNumber: '', allStudentsOver18: false, liveScanCompleted: true, mandatedReporterCompleted: true,
  }

  it('accepts names, email, phone and the safeguard answers alone', async () => {
    const { assistantRegistrationSchema } = await import('./coach-registration')
    expect(assistantRegistrationSchema.parse(answers)).toEqual({
      ...answers, firstName: 'Fixture', email: 'assistant@example.invalid',
    })
  })

  it('requires both safeguards unless all students are over 18, and clears them when they are', async () => {
    const { assistantRegistrationSchema } = await import('./coach-registration')
    const missing = assistantRegistrationSchema.safeParse({ ...answers, liveScanCompleted: false, mandatedReporterCompleted: false })
    expect(missing.success).toBe(false)
    expect(missing.error?.issues.map(issue => issue.path[0])).toEqual(['liveScanCompleted', 'mandatedReporterCompleted'])
    expect(assistantRegistrationSchema.parse({ ...answers, allStudentsOver18: true })).toMatchObject({
      allStudentsOver18: true, liveScanCompleted: false, mandatedReporterCompleted: false,
    })
  })

  it('rejects answers that belong to the full coach form', async () => {
    const { assistantRegistrationSchema } = await import('./coach-registration')
    expect(assistantRegistrationSchema.safeParse({ ...answers, feeOption: 'any' }).success).toBe(false)
    expect(assistantRegistrationSchema.safeParse({ ...answers, organizationType: 'Other' }).success).toBe(false)
  })

  it('stores a short record that the full record schema refuses', async () => {
    const { isAssistantMeta, registrationMetaV2Schema, storedRegistrationMetaSchema } = await import('./coach-registration')
    const stored = { version: 2, assistant: true, all_students_over_18: false }
    const parsed = storedRegistrationMetaSchema.parse(stored)
    expect(isAssistantMeta(parsed)).toBe(true)
    expect(registrationMetaV2Schema.safeParse(stored).success).toBe(false)
    expect(storedRegistrationMetaSchema.safeParse({ ...stored, fee_option: 'any' }).success).toBe(false)
  })
})
