import { describe, expect, it } from 'vitest'
import { REGISTRATION_SEASON } from '@/lib/constants/registration-season'
import {
  experienceOptions, feeOptions, paymentChoiceOptions, scholarshipAmountOptions,
  type RegistrationEmailKind, type RegistrationMetaV2,
} from '@/lib/validation/coach-registration'
import { renderAssistantInvitation, renderRegistrationEmail, selectRegistrationEmails } from './emails'

const waived: RegistrationMetaV2 = {
  version: 2,
  school: {
    name: 'Fixture School',
    street: '123 Example Street',
    city: 'Example City',
    state: 'CA',
    zip: '00001',
    district: 'Fixture District',
    region: 'Fixture Region',
  },
  shipping_address_choice: 'Organization Address',
  participated_before: false,
  experience: [experienceOptions[0]],
  all_students_over_18: false,
  fee_option: feeOptions[0],
  comments: '',
}

const payment: RegistrationMetaV2 = {
  ...waived,
  fee_option: feeOptions[1],
  payment_choice: paymentChoiceOptions[1],
}

const scholarship: RegistrationMetaV2 = {
  ...waived,
  fee_option: feeOptions[1],
  payment_choice: paymentChoiceOptions[0],
  scholarship: {
    amount: scholarshipAmountOptions[0],
    reason: 'Fixture scholarship reason',
    other_funding: 'Fixture funding sources',
  },
}

const coach = {
  firstName: 'Fixture',
  lastName: 'Coach',
  email: 'coach@example.invalid',
  mobileNumber: '+19515550100',
  liveScanCompleted: true,
  mandatedReporterCompleted: false,
}

describe('registration email selection', () => {
  it.each([
    ['fee_waived', waived],
    ['payment', payment],
    ['scholarship', scholarship],
  ] as const)('selects the summary and exactly one %s email', (kind, meta) => {
    expect(selectRegistrationEmails(meta)).toEqual(['summary', kind])
  })
})

describe('registration email rendering', () => {
  it('summarizes the school branch and submitted answers without obsolete form fields', () => {
    const meta: RegistrationMetaV2 = {
      ...scholarship,
      shipping_address_choice: 'Other',
      alternate_address: 'Fixture mailing address',
      participated_before: true,
      participation_years: ['2018', '2025'],
      comments: 'Fixture comment',
    }
    const { html, text } = renderRegistrationEmail('summary', { ...coach, meta })

    for (const body of [html, text]) {
      for (const value of [
        'Fixture Coach', coach.email, coach.mobileNumber, 'Fixture School', '123 Example Street',
        'Example City', 'CA', '00001', 'Fixture District', 'Fixture Region', 'Fixture mailing address',
        '2018', '2025', experienceOptions[0], feeOptions[1], paymentChoiceOptions[0],
        'I have completed a Live Scan for the organization I coach for. Yes',
        'I have completed Mandated Reporter training within the past 2 years. No',
        scholarshipAmountOptions[0], 'Fixture scholarship reason', 'Fixture funding sources', 'Fixture comment',
      ]) {
        expect(body).toContain(value)
      }
      expect(body).not.toMatch(/Division|Number of Teams|Number of Players|Team over 18|\{\{\w+\}\}/)
    }
    expect(text).not.toMatch(/<\/?(?:p|u|br)\b/)
  })

  it('uses the Other branch and renders only the fields used by that submission', () => {
    const meta: RegistrationMetaV2 = {
      ...waived,
      school: undefined,
      organization: { name: 'Fixture Organization', street: '456 Example Road', city: 'Example City', zip: '00002' },
      all_students_over_18: true,
    }
    const { text } = renderRegistrationEmail('summary', { ...coach, meta })
    expect(text).toContain('Fixture Organization')
    expect(text).toContain('456 Example Road')
    expect(text).toContain('All Students are Over 18 Years Old: Yes')
    expect(text).not.toMatch(/School Name|District|Region|Alternate Shipping Address|Participation Years|Scholarship Amount|Live Scan|Mandated Reporter/)
  })

  it('escapes coach-supplied values both inside summary blocks and in the template', () => {
    const answer = '<b>&"x"'
    const meta: RegistrationMetaV2 = {
      ...scholarship,
      school: { ...waived.school!, name: answer },
      scholarship: { ...scholarship.scholarship!, reason: answer },
      comments: 'Literal {{firstName}} and &lt;b&gt;',
    }
    const { html, text } = renderRegistrationEmail('summary', { ...coach, firstName: answer, meta })

    expect(html).toContain('Dear &lt;b&gt;&amp;&quot;x&quot;')
    expect(html).toContain('School Name: &lt;b&gt;&amp;&quot;x&quot;')
    expect(html).toContain('Reason for needing a scholarship: &lt;b&gt;&amp;&quot;x&quot;')
    expect(html).not.toContain(answer)
    expect(text).toContain(`School Name: ${answer}`)
    expect(text).toContain('Literal {{firstName}} and &lt;b&gt;')
  })

  it.each<[RegistrationEmailKind, string]>([
    ['summary', 'Thank you for completing "IE California Mayors Cyber Cup Coach\'s Registration"'],
    ['fee_waived', 'Registration Confirmation'],
    ['payment', 'Mayors Cup Registration'],
    ['scholarship', 'Mayors Cup Scholarship Request Received'],
  ])('uses the approved subject and greeting for %s', (kind, subject) => {
    const result = renderRegistrationEmail(kind, { ...coach, meta: waived })
    expect(result.subject).toBe(subject)
    expect(result.html).toContain('Dear Fixture,')
    expect(result.text).toContain('Dear Fixture,')
  })

  it('renders the approved welcome and keeps both dashboard destinations in the text part', () => {
    const { subject, html, text } = renderRegistrationEmail('welcome', { lastName: '<Coach>&' })
    expect(subject).toBe('Ready, Set, Go Coaches!!!')
    expect(html).toContain('Greetings, coach &lt;Coach&gt;&amp;,')
    expect(html).toContain('Welcome! Your registration is complete and your Coach Dashboard is ready.')
    expect(html).toContain('Sign in with the email address and password you used to register, and bookmark')
    expect(html).toContain('<strong>Getting started</strong>')
    expect(html).toContain('Training materials and the workflow document are in the Coach Library.')
    expect(html).toContain('Questions? Send us an in-app message from your dashboard.')
    expect(html).toContain('href="https://coach.cyber-guild.org/dashboard/library"')
    expect(html).toContain('src="https://coach.cyber-guild.org/email/mayors-cup-header.jpg"')
    expect(html).not.toContain('sendgrid.net')
    expect(html).not.toMatch(/vimeo\.com|syned\.org\/learn|<Coach>|\{\{\w+\}\}/)
    expect(text).toContain('COACH LIBRARY (https://coach.cyber-guild.org/dashboard/library)')
    expect(text).toContain('COACH DASHBOARD (https://coach.cyber-guild.org)')
    expect(text).toContain('Greetings, coach <Coach>&,')
    expect(text).not.toMatch(/@media|&nbsp;|&rsquo;/)
    expect(text).not.toMatch(/\b20\d\d\b/)
  })

  it('keeps every registration email template free of season years and dates', () => {
    for (const [kind, { subject, body }] of Object.entries(REGISTRATION_SEASON.emails)) {
      if (kind === 'welcome') continue
      expect(subject + body, kind).not.toMatch(/\b20\d\d\b|this year|season/)
    }
  })

  it('includes the payment destination in both versions of the payment email', () => {
    const result = renderRegistrationEmail('payment', { ...coach, meta: payment })
    expect(result.html).toContain(`href="${REGISTRATION_SEASON.paymentUrl}"`)
    expect(result.text).toContain(REGISTRATION_SEASON.paymentUrl)
    expect(result.text).toContain(REGISTRATION_SEASON.paymentContact.email)
  })
})

describe('assistant invitation email', () => {
  it('includes the coach, school and registration URL with escaped HTML and readable plain text', () => {
    const registerUrl = 'https://coach.example.test/auth/register?a=1&b=2'
    const message = renderAssistantInvitation({ headCoachName: 'Roster <Coach>', school: 'School & District', registerUrl })

    expect(message.subject).toContain('assistant coach')
    expect(message.html).toContain('Roster &lt;Coach&gt; at School &amp; District')
    expect(message.html).toContain('href="https://coach.example.test/auth/register?a=1&amp;b=2"')
    expect(message.html).not.toContain('<Coach>')
    expect(message.text).toContain('Roster <Coach> at School & District')
    expect(message.text).toContain(registerUrl)
    expect(message.text).not.toMatch(/<p>|<a href|email_school|parent_email|student name/i)
  })
})
