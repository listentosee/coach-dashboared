import { describe, expect, it } from 'vitest'
import {
  experienceOptions, feeOptions, paymentChoiceOptions, scholarshipAmountOptions, type RegistrationMetaV2,
} from '@/lib/validation/coach-registration'
import {
  buildCoachColumnValues, coachStatusLabel, MONDAY_COACH_COLUMNS, toMondayPhone, type MondayCoachRecord,
} from './coach-columns'

type FullCoachRecord = MondayCoachRecord & { meta: RegistrationMetaV2 }

const schoolCoach: FullCoachRecord = {
  email: ' FIXTURE@example.invalid ',
  firstName: 'Fixture',
  lastName: 'Coach',
  fullName: 'Fixture Coach',
  mobileNumber: '(951) 555-0100',
  liveScanCompleted: true,
  mandatedReporterCompleted: false,
  meta: {
    version: 2,
    school: {
      name: 'Fixture School',
      street: '123 Example Avenue',
      city: 'Fixture City',
      state: 'CA',
      zip: '00001',
      district: 'Fixture District',
      region: 'Fixture Region',
    },
    shipping_address_choice: 'Other',
    alternate_address: 'Fixture mailing address',
    participated_before: true,
    participation_years: ['2018', '2025'],
    experience: [experienceOptions[0], experienceOptions[2]],
    all_students_over_18: false,
    fee_option: feeOptions[0],
    comments: 'Fixture note',
  },
}

const otherCoach: FullCoachRecord = {
  ...schoolCoach,
  mobileNumber: '',
  liveScanCompleted: false,
  mandatedReporterCompleted: false,
  meta: {
    version: 2,
    organization: {
      name: 'Fixture Organization',
      street: '456 Example Road',
      city: 'Fixture City',
      zip: '00002',
    },
    shipping_address_choice: 'Organization Address',
    participated_before: false,
    experience: [experienceOptions[1]],
    all_students_over_18: true,
    fee_option: feeOptions[1],
    payment_choice: paymentChoiceOptions[0],
    scholarship: {
      amount: scholarshipAmountOptions[0],
      reason: 'Fixture reason',
      other_funding: 'Fixture other funding',
    },
    comments: ' ',
  },
}

describe('Monday coach columns', () => {
  it('writes every mapped school value in the documented format', () => {
    expect(buildCoachColumnValues(schoolCoach)).toEqual({
      text_mktt5k6q: 'Fixture',
      text_mktt59zh: 'Coach',
      text_mkttf3pv: 'fixture@example.invalid',
      phone: { phone: '+19515550100', countryShortName: 'US' },
      text_mkttvm6j: 'Fixture School',
      text_mktt1k86: '123 Example Avenue',
      text_mkttvb24: 'Fixture City',
      text_mkttdfpj: 'CA',
      text_mkttdvrk: '00001',
      text_mktvd29t: 'Fixture Region',
      text_mkttw6qp: 'Fixture mailing address',
      text_mktzc1y9: 'Yes',
      dropdown_mktvb7nm: { labels: ['2018', '2025'] },
      dropdown_mktzzsav: { labels: [experienceOptions[0], experienceOptions[2]] },
      boolean_mkv7bk75: { checked: 'true' },
      text_mktzba06: feeOptions[0],
      text4: 'Fixture note',
      dropdown_mkwhth7p: { labels: ['Submitted'] },
      status5: { label: 'Form Submision' },
    })
  })

  it('writes every mapped Other value, with a ZIP and no State', () => {
    expect(buildCoachColumnValues(otherCoach)).toEqual({
      text_mktt5k6q: 'Fixture',
      text_mktt59zh: 'Coach',
      text_mkttf3pv: 'fixture@example.invalid',
      text: 'Fixture Organization',
      text_mktt1k86: '456 Example Road',
      text_mkttvb24: 'Fixture City',
      text_mkttdvrk: '00002',
      text_mktzc1y9: 'No',
      dropdown_mktzzsav: { labels: [experienceOptions[1]] },
      boolean_mkv78cb7: { checked: 'true' },
      text_mktzba06: feeOptions[1],
      text_mktza4ca: paymentChoiceOptions[0],
      text_mktz10ba: scholarshipAmountOptions[0],
      text_mktzk7y2: 'Fixture reason',
      text_mktzz749: 'Fixture other funding',
      dropdown_mkwhth7p: { labels: ['Scholarship'] },
      status5: { label: 'Scholarship Approval' },
    })
  })

  it.each(['(951) 555-0100', '951-555-0100', '+1 951 555 0100'])('normalizes %s to a US phone value', number => {
    expect(toMondayPhone(number)).toEqual({ phone: '+19515550100', countryShortName: 'US' })
  })

  it.each(['', '   ', '555-0100', '+44 20 7946 0958', '951A5550100'])('omits blank or invalid phone value %j', number => {
    expect(toMondayPhone(number)).toBeNull()
  })

  it.each(['create', 'update'] as const)('links the selected school on %s', operation => {
    const selected: FullCoachRecord = {
      ...schoolCoach,
      meta: { ...schoolCoach.meta, school: { ...schoolCoach.meta.school!, monday_school_id: '12345' } },
    }
    expect(buildCoachColumnValues(selected, operation).board_relation_mktt2wjr).toEqual({ item_ids: ['12345'] })
  })

  it('omits the relation on create and clears it on update for a manual or Other entry', () => {
    for (const coach of [schoolCoach, otherCoach]) {
      expect(buildCoachColumnValues(coach, 'create')).not.toHaveProperty('board_relation_mktt2wjr')
      expect(buildCoachColumnValues(coach, 'update').board_relation_mktt2wjr).toBeNull()
    }
  })

  it.each([
    ['waived', schoolCoach.meta, 'Submitted', 'Form Submision'],
    ['scholarship', otherCoach.meta, 'Scholarship', 'Scholarship Approval'],
    ['payment', { ...otherCoach.meta, payment_choice: paymentChoiceOptions[1], scholarship: undefined }, 'Payment', 'Payment Confirmation Needed'],
  ] as const)('writes Form State and Status on create and update for %s', (_feePath, meta, formState, status) => {
    for (const operation of ['create', 'update'] as const) {
      const columns = buildCoachColumnValues({ ...schoolCoach, meta }, operation)
      expect(columns.dropdown_mkwhth7p).toEqual({ labels: [formState] })
      expect(columns.status5).toEqual({ label: status })
    }
  })

  it('sets assistant Form State and Status and omits fee fields on create', () => {
    const columns = buildCoachColumnValues(otherCoach, 'create', { assistant: true })
    expect(columns.dropdown_mkwhth7p).toEqual({ labels: ['Submitted'] })
    expect(columns.status5).toEqual({ label: 'Ast. Coach' })
    for (const id of ['text_mktzba06', 'text_mktza4ca', 'text_mktz10ba', 'text_mktzk7y2', 'text_mktzz749']) {
      expect(columns).not.toHaveProperty(id)
    }
  })

  it('clears old fee fields when updating an assistant registration', () => {
    const columns = buildCoachColumnValues(otherCoach, 'update', { assistant: true })
    expect(columns).toMatchObject({
      dropdown_mkwhth7p: { labels: ['Submitted'] },
      status5: { label: 'Ast. Coach' },
      text_mktzba06: null,
      text_mktza4ca: null,
      text_mktz10ba: null,
      text_mktzk7y2: null,
      text_mktzz749: null,
    })
  })

  it('maps the fee path to the board status label', () => {
    expect(coachStatusLabel(schoolCoach.meta)).toBe('Submitted')
    expect(coachStatusLabel(otherCoach.meta)).toBe('Scholarship')
    expect(coachStatusLabel({ ...otherCoach.meta, payment_choice: paymentChoiceOptions[1], scholarship: undefined })).toBe('Payment')
  })

  it('writes only the answers the assistant form collects, with the inherited school', () => {
    const assistant = {
      ...schoolCoach,
      meta: { version: 2, assistant: true, all_students_over_18: false } as const,
      organizationName: 'Head Coach School',
      organizationIsSchool: true,
    }
    const created = buildCoachColumnValues(assistant, 'create', { assistant: true })
    const columns = MONDAY_COACH_COLUMNS
    expect(created).toMatchObject({
      [columns.firstName]: assistant.firstName,
      [columns.lastName]: assistant.lastName,
      [columns.schoolName]: 'Head Coach School',
      [columns.formState]: { labels: ['Submitted'] },
      [columns.status]: { label: 'Ast. Coach' },
    })
    for (const id of [columns.organization, columns.street, columns.participatedBefore, columns.experience, columns.feeOption, columns.schoolRelation]) {
      expect(created).not.toHaveProperty(id)
    }
    expect(buildCoachColumnValues({ ...assistant, organizationIsSchool: false }, 'create', { assistant: true }))
      .toMatchObject({ [columns.organization]: 'Head Coach School' })
  })
})
