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

export const coachRegistrationSchema = z.object({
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

export type CoachRegistration = z.infer<typeof coachRegistrationSchema>
