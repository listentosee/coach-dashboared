import { REGISTRATION_SEASON } from '@/lib/constants/registration-season'
import {
  feeOptions, isAssistantMeta, paymentChoiceOptions, type RegistrationEmailKind, type RegistrationMetaV2,
  type StoredRegistrationMeta,
} from '@/lib/validation/coach-registration'

type RegistrationEmailContext = {
  firstName: string
  lastName: string
  email: string
  mobileNumber: string
  liveScanCompleted: boolean
  mandatedReporterCompleted: boolean
  meta: StoredRegistrationMeta
}

const escapedCharacters: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}
const decodedEntities = Object.fromEntries(
  Object.entries(escapedCharacters).map(([character, entity]) => [entity, character]),
)

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, character => escapedCharacters[character])
}

function answerLines(answers: readonly (readonly [label: string, value: string | undefined])[]): string {
  const lines: string[] = []
  for (const [label, value] of answers) {
    if (value) lines.push('<p>' + label + ': ' + escapeHtml(value).replace(/\r\n?|\n/g, '<br>') + '</p>')
  }
  return lines.join('\n')
}

function summaryValues(ctx: RegistrationEmailContext): Record<string, string> {
  const { meta } = ctx
  if (isAssistantMeta(meta)) throw new Error('The assistant form has no registration summary.')
  const { school, organization, scholarship } = meta
  const organizationDetails = school
    ? answerLines([
      ['School Name', school.name],
      ['School Street Address', school.street],
      ['School City', school.city],
      ['School State', school.state],
      ['School ZIP Code', school.zip],
      ['District', school.district],
      ['Region', school.region],
    ])
    : answerLines([
      ['Organization', organization?.name],
      ['Organization Mailing Street Address', organization?.street],
      ['Organization City', organization?.city],
      ['Organization ZIP Code', organization?.zip],
    ])
  const verificationDetails = [
    '<p>All Students are Over 18 Years Old: ' + (meta.all_students_over_18 ? 'Yes' : 'No') + '</p>',
  ]
  if (!meta.all_students_over_18) {
    verificationDetails.push(
      '<p>I have completed a Live Scan for the organization I coach for. ' + (ctx.liveScanCompleted ? 'Yes' : 'No') + '</p>',
      '<p>I have completed Mandated Reporter training within the past 2 years. ' + (ctx.mandatedReporterCompleted ? 'Yes' : 'No') + '</p>',
    )
  }

  return {
    email: escapeHtml(ctx.email),
    mobileNumber: escapeHtml(ctx.mobileNumber),
    organizationDetails,
    shippingDetails: answerLines([
      ['Shipping for coins and awards', meta.shipping_address_choice],
      ['Alternate Shipping Address', meta.alternate_address],
    ]),
    participatedBefore: meta.participated_before ? 'Yes' : 'No',
    participationYears: meta.participation_years ? 'Participation Years: ' + escapeHtml(meta.participation_years.join(', ')) : '',
    experience: escapeHtml(meta.experience.join(', ')),
    verificationDetails: verificationDetails.join('\n'),
    feeOption: escapeHtml(meta.fee_option),
    feeDetails: answerLines([
      ['Payment Choice', meta.payment_choice],
      ['Scholarship Amount', scholarship?.amount],
      ['Reason for needing a scholarship', scholarship?.reason],
      ['Other funding sources sought', scholarship?.other_funding],
    ]),
    comments: escapeHtml(meta.comments).replace(/\r\n?|\n/g, '<br>'),
  }
}

export function selectRegistrationEmails(meta: RegistrationMetaV2): RegistrationEmailKind[] {
  if (meta.fee_option === feeOptions[0]) return ['summary', 'fee_waived']
  if (meta.payment_choice === paymentChoiceOptions[0]) return ['summary', 'scholarship']
  return ['summary', 'payment']
}

export function renderRegistrationEmail(
  ...[kind, ctx]: [kind: 'welcome', ctx: { lastName: string }] |
    [kind: RegistrationEmailKind, ctx: RegistrationEmailContext]
): { subject: string; html: string; text: string } {
  const { subject, body } = REGISTRATION_SEASON.emails[kind]
  const values: Record<string, string> = {
    lastName: escapeHtml(ctx.lastName),
    ...('firstName' in ctx && {
      firstName: escapeHtml(ctx.firstName),
      ...(kind === 'summary' && summaryValues(ctx)),
    }),
  }
  const html = body.replace(/\{\{(\w+)\}\}/g, (_, key: string) =>
    Object.hasOwn(values, key) ? values[key] : '',
  )

  // Only the template and answer labels contribute markup. Decode answers after removing tags.
  const textSource = kind === 'welcome'
    ? html.replace(/^[\s\S]*?<body\b[^>]*>/i, '').replace(/<!--[\s\S]*?-->/g, '').replace(/&nbsp;/g, ' ')
    : html
  const text = textSource
    .replace(/<a href="([^"]+)"[^>]*>(.*?)<\/a>/g, '$2 ($1)')
    .replace(/<br>/g, '\n')
    .replace(/<\/p>\n?/g, '\n\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&(?:amp|lt|gt|quot|#39);/g, entity => decodedEntities[entity])
    .replace(/\n{3,}/g, '\n\n')
    .trim()

  return { subject, html, text }
}

export function renderAssistantInvitation({
  headCoachName, school, registerUrl,
}: {
  headCoachName: string
  school: string | null
  registerUrl: string
}): { subject: string; html: string; text: string } {
  const subject = 'Invitation to register as an assistant coach'
  const invitation = `${headCoachName}${school ? ` at ${school}` : ''} has invited you to be an assistant coach in the Inland Empire Mayors Cyber Cup.`
  const instructions = 'Use the email address that received this invitation when you register.'
  const signature = REGISTRATION_SEASON.adminSignature
  const html = [
    `<p>${escapeHtml(invitation)}</p>`,
    `<p>${escapeHtml(instructions)}</p>`,
    `<p><a href="${escapeHtml(registerUrl)}">Register as an assistant coach</a></p>`,
    `<p>${signature.map(escapeHtml).join('<br>')}</p>`,
  ].join('\n')
  const text = [invitation, instructions, `Register as an assistant coach: ${registerUrl}`, signature.join('\n')].join('\n\n')

  return { subject, html, text }
}
