import { z } from 'zod'

export const organizationOptions = ['CA Education Institution (In IE Region)', 'Other'] as const
export const shippingOptions = ['Organization Address', 'Other'] as const
export const experienceOptions = [
  'Cyber Coach',
  'New to coaching',
  'Participated in CyberPatriot',
  "Participated in CTF's",
  'Teach cybersecurity classes',
  'Participated in NCL',
  'Participated in Mayors Cup',
  'Teach computer science classes',
  'Participated in College Cyber Competitions',
] as const
export const feeOptions = [
  'K-12 public school in Inland Empire (fee waived)',
  'K-12 school outside IE region ($500 fee per coach required)',
  'Charter or Private School ($500 fee per coach required)',
  'Community College ($500 fee per coach required)',
] as const
export const addressFields = [
  { key: 'address', label: 'Address', autoComplete: 'street-address', error: 'Enter an address.' },
  { key: 'city', label: 'City', autoComplete: 'address-level2', error: 'Enter a city.' },
  { key: 'state', label: 'State/Province', autoComplete: 'address-level1', error: 'Enter a state or province.' },
  { key: 'zip', label: 'ZIP/Postal code', autoComplete: 'postal-code', error: 'Enter a ZIP or postal code.' },
] as const

export const legacyCoachRegistrationSchema = z.object({
  firstName: z.string().trim().min(1, 'Enter your first name.'),
  lastName: z.string().trim().min(1, 'Enter your last name.'),
  email: z.string().trim().email('Enter a valid email address.').toLowerCase(),
  mobileNumber: z.string().trim(),
  schoolName: z.string().trim().min(1, 'Enter the school or organization name.'),
  organizationType: z.enum(organizationOptions, { message: 'Select an organization type.' }),
  shipping: z.enum(shippingOptions, { message: 'Select a shipping address.' }),
  alternateAddress: z.object({
    address: z.string().trim(),
    city: z.string().trim(),
    state: z.string().trim(),
    zip: z.string().trim(),
  }),
  participated: z.enum(['Yes', 'No'], { message: 'Select Yes or No.' }),
  experience: z.array(z.enum(experienceOptions)).min(1, 'Select at least one experience option.'),
  feeOption: z.enum(feeOptions, { message: 'Select a registration fee option.' }),
  comments: z.string().trim(),
  allStudentsOver18: z.boolean(),
  liveScanCompleted: z.boolean(),
  mandatedReporterCompleted: z.boolean(),
}).superRefine((value, context) => {
  if (value.shipping === 'Other') {
    for (const field of addressFields) {
      if (!value.alternateAddress[field.key]) {
        context.addIssue({ code: 'custom', path: ['alternateAddress', field.key], message: field.error })
      }
    }
  }
})

export type LegacyCoachRegistration = z.infer<typeof legacyCoachRegistrationSchema>

export const paymentChoiceOptions = [
  'Scholarship Requested (funds may not be available)',
  'Payment of $500 per coach will be made to IECF',
] as const
export const scholarshipAmountOptions = [
  '$500 for 1 Coach',
  '$1,000 for 2 Coaches',
  '$1,500 for 3 Coaches',
  '$2,000 for 4 Coaches',
] as const
export const participationYearOptions = ['2018', '2019', '2020', '2021', '2022', '2023', '2024', '2025'] as const

const shortAnswer = z.string().trim().max(200)
const longAnswer = z.string().trim().max(1000)
const organizationAddressFields = {
  name: shortAnswer.min(1, 'Enter a name.'),
  street: shortAnswer.min(1, 'Enter a street address.'),
  city: shortAnswer.min(1, 'Enter a city.'),
  zip: shortAnswer.min(1, 'Enter a ZIP code.'),
}
const organizationSchema = z.object(organizationAddressFields).strict()
const schoolSchema = organizationSchema.extend({
  state: shortAnswer.min(1, 'Enter a state.'),
  district: shortAnswer.min(1, 'Enter a district.'),
  region: shortAnswer.optional(),
})
const participationYearsSchema = z.array(z.enum(participationYearOptions)).max(participationYearOptions.length)
const experienceSchema = z.array(z.enum(experienceOptions))
  .min(1, 'Select at least one experience option.')
  .max(experienceOptions.length)
const scholarshipSchema = z.object({
  amount: z.enum(scholarshipAmountOptions, { message: 'Select a scholarship amount.' }),
  reason: longAnswer.min(1, 'Enter the reason for requesting a scholarship.'),
  otherFunding: longAnswer.min(1, 'Enter the other funding sources you sought.'),
}).strict()

export const coachRegistrationSchema = z.object({
  firstName: shortAnswer.min(1, 'Enter your first name.'),
  lastName: shortAnswer.min(1, 'Enter your last name.'),
  email: shortAnswer.email('Enter a valid email address.').toLowerCase(),
  mobileNumber: shortAnswer.default(''),
  organizationType: z.enum(organizationOptions, { message: 'Select an organization type.' }),
  school: schoolSchema.optional(),
  organization: organizationSchema.optional(),
  shipping: z.enum(shippingOptions, { message: 'Select a shipping address.' }),
  alternateAddress: longAnswer.default(''),
  participated: z.enum(['Yes', 'No'], { message: 'Select Yes or No.' }),
  participationYears: participationYearsSchema.default([]),
  experience: experienceSchema,
  feeOption: z.enum(feeOptions, { message: 'Select a registration fee option.' }),
  paymentChoice: z.enum(paymentChoiceOptions, { message: 'Select a payment choice.' }).optional(),
  scholarship: scholarshipSchema.optional(),
  comments: longAnswer.default(''),
  allStudentsOver18: z.boolean().default(false),
  liveScanCompleted: z.boolean().default(false),
  mandatedReporterCompleted: z.boolean().default(false),
}).superRefine((value, context) => {
  const expectsSchool = value.organizationType === organizationOptions[0]
  const expectsAlternateAddress = value.shipping === 'Other'
  const expectsPayment = value.feeOption !== feeOptions[0]
  const expectsScholarship = value.paymentChoice === paymentChoiceOptions[0]
  if (expectsSchool !== Boolean(value.school)) {
    context.addIssue({ code: 'custom', path: ['school'], message: expectsSchool
      ? 'Enter the school details.'
      : 'School details are only accepted for CA Education.' })
  }
  if (expectsSchool === Boolean(value.organization)) {
    context.addIssue({ code: 'custom', path: ['organization'], message: expectsSchool
      ? 'Organization details are only accepted for Other.'
      : 'Enter the organization details.' })
  }
  if (expectsAlternateAddress !== Boolean(value.alternateAddress)) {
    context.addIssue({ code: 'custom', path: ['alternateAddress'], message: expectsAlternateAddress
      ? 'Enter the alternate mailing address.'
      : 'Alternate mailing details are only accepted for Other shipping.' })
  }
  if (value.participated === 'Yes' && value.participationYears.length === 0) {
    context.addIssue({ code: 'custom', path: ['participationYears'], message: 'Select at least one participation year.' })
  }
  if (expectsPayment !== Boolean(value.paymentChoice)) {
    context.addIssue({ code: 'custom', path: ['paymentChoice'], message: expectsPayment
      ? 'Select a payment choice.'
      : 'A payment choice is only accepted when a fee is due.' })
  }
  if (expectsScholarship !== Boolean(value.scholarship)) {
    context.addIssue({ code: 'custom', path: ['scholarship'], message: expectsScholarship
      ? 'Enter the scholarship details.'
      : 'Scholarship details are only accepted for a scholarship request.' })
  }
}).transform(value => ({
  ...value,
  participationYears: value.participated === 'Yes' ? value.participationYears : [],
  liveScanCompleted: !value.allStudentsOver18 && value.liveScanCompleted,
  mandatedReporterCompleted: !value.allStudentsOver18 && value.mandatedReporterCompleted,
}))

export type CoachRegistration = z.infer<typeof coachRegistrationSchema>
export type RegistrationEmailKind = 'summary' | 'fee_waived' | 'payment' | 'scholarship'

export const registrationMetaV2Schema = z.object({
  version: z.literal(2),
  school: schoolSchema.optional(),
  organization: organizationSchema.optional(),
  shipping_address_choice: z.enum(shippingOptions),
  alternate_address: longAnswer.min(1).optional(),
  participated_before: z.boolean(),
  participation_years: participationYearsSchema.min(1).optional(),
  experience: experienceSchema,
  all_students_over_18: z.boolean(),
  fee_option: z.enum(feeOptions),
  payment_choice: z.enum(paymentChoiceOptions).optional(),
  scholarship: scholarshipSchema.omit({ otherFunding: true }).extend({
    other_funding: longAnswer.min(1),
  }).optional(),
  comments: longAnswer,
}).strict().superRefine((value, context) => {
  if (Boolean(value.school) === Boolean(value.organization)) {
    context.addIssue({ code: 'custom', path: ['organization'], message: 'Expected one organization branch.' })
  }
  if ((value.shipping_address_choice === 'Other') !== Boolean(value.alternate_address)) {
    context.addIssue({ code: 'custom', path: ['alternate_address'], message: 'Address does not match the shipping choice.' })
  }
  if (value.participated_before !== Boolean(value.participation_years)) {
    context.addIssue({ code: 'custom', path: ['participation_years'], message: 'Years do not match prior participation.' })
  }
  if ((value.fee_option !== feeOptions[0]) !== Boolean(value.payment_choice)) {
    context.addIssue({ code: 'custom', path: ['payment_choice'], message: 'Payment choice does not match the fee option.' })
  }
  if ((value.payment_choice === paymentChoiceOptions[0]) !== Boolean(value.scholarship)) {
    context.addIssue({ code: 'custom', path: ['scholarship'], message: 'Scholarship does not match the payment choice.' })
  }
})

export type RegistrationMetaV2 = z.infer<typeof registrationMetaV2Schema>

export function buildRegistrationMeta(values: CoachRegistration): RegistrationMetaV2 {
  const { school, organization, shipping, participated, experience, feeOption, paymentChoice, scholarship } = values
  return {
    version: 2,
    ...(values.organizationType === organizationOptions[0] ? { school } : { organization }),
    shipping_address_choice: shipping,
    ...(shipping === 'Other' && { alternate_address: values.alternateAddress }),
    participated_before: participated === 'Yes',
    ...(participated === 'Yes' && { participation_years: values.participationYears }),
    experience,
    all_students_over_18: values.allStudentsOver18,
    fee_option: feeOption,
    ...(feeOption !== feeOptions[0] && paymentChoice && { payment_choice: paymentChoice }),
    ...(feeOption !== feeOptions[0] && paymentChoice === paymentChoiceOptions[0] && scholarship && {
      scholarship: {
        amount: scholarship.amount,
        reason: scholarship.reason,
        other_funding: scholarship.otherFunding,
      },
    }),
    comments: values.comments,
  }
}

export function registrationSchoolName(values: CoachRegistration): string {
  const organization = values.organizationType === organizationOptions[0] ? values.school : values.organization
  if (!organization) throw new Error('Missing registration organization.')
  return organization.name
}
