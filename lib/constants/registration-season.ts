import type { RegistrationEmailKind } from '@/lib/validation/coach-registration'

import { registrationWelcomeHtml } from './registration-welcome-html'

const year = 2026
const paymentUrl = 'https://inlandempire.fcsuite.com/erp/donate/list/event?event_date_id=2815'
const paymentContact = {
  name: 'Kelsey Bates',
  email: 'KBates@iegives.org',
  phone: '(951) 241-7777',
}
const adminEmail = 'cyber@syned.org'
const adminPhone = '(866) 420-4573 x802'
const adminSignature = ['Mayors Cup Administration', adminEmail, adminPhone]

export const REGISTRATION_SEASON = {
  year,
  eventDate: 'April 25, 2026',
  location: 'Virtual Event',
  registrationDeadline: 'February 28, 2026',
  introText: 'This registration is the first step for coaches. We encourage you to recruit new players.',
  waiverText: 'All participants (or parent/guardians) must sign a liability waiver and release form (this will be provided upon participant registration by the coach). You will designate which participants are 18 or older when you add them in your Dashboard.',
  feeText: '$500 Fee per coach - Fee waived for all public K-12 middle schools and high schools. Private schools, charter schools, and college teams are required to pay the fee. Scholarships will be available depending on funding.',
  paymentUrl,
  paymentText: {
    destination: 'Clicking the link will open a new tab and take you to the Inland Empire Community Foundation Fund for Cybersecurity Awareness in the Inland Empire.',
    instructions: 'Select “Sponsor Coach/Teacher” and proceed to payment.',
    donation: 'Your payment will be considered a donation.',
    returnToForm: 'Please return to this form to submit your registration after payment has been made.',
  },
  paymentContact,
  sender: {
    name: 'IE Mayors Cyber Cup Administrator',
    email: adminEmail,
    replyTo: adminEmail,
  },
  adminSignature,
  emails: {
    summary: {
      subject: 'Thank you for completing "IE California Mayors Cyber Cup Coach\'s Registration"',
      body: `<p>Dear {{firstName}},</p>
<p>Thank you for registering for the ${year} Inland Empire California Mayors Cyber Cup (CMCC).</p>
<p>The registration information you provided is shown below. Check your email for further information and instructions.</p>
<p>IE CMCC Administration<br>${adminEmail}<br>${adminPhone}</p>
<p><u>Coach</u></p>
<p>{{firstName}} {{lastName}}<br>{{email}}<br>{{mobileNumber}}</p>
<p><u>Organization</u></p>
{{organizationDetails}}
{{shippingDetails}}
<p><u>Participation and experience</u></p>
<p>Prior Participation: {{participatedBefore}}<br>{{participationYears}}<br>Coaching Experience: {{experience}}</p>
<p><u>Verification</u></p>
{{verificationDetails}}
<p><u>Registration</u></p>
<p>{{feeOption}}</p>
{{feeDetails}}
<p><u>Comments</u></p>
<p>{{comments}}</p>`,
    },
    fee_waived: {
      subject: 'Registration Confirmation',
      body: `<p>Dear {{firstName}},</p>
<p>Thank you for your registration for the ${year} Inland Empire Mayors Cyber Cup season. This is a note confirming the receipt of your registration information. You will receive further instructions when your registration information has been reviewed.</p>
<p>We look forward to having your participation this year.</p>
<p>The IE Mayors Cup team<br>${adminEmail}<br>Website: <a href="https://iemayorscup.com" rel="noopener noreferrer" target="_blank">iemayorscup.com</a></p>`,
    },
    payment: {
      subject: 'Mayors Cup Registration',
      body: `<p>Dear {{firstName}},</p>
<p>Thank you for registering for the Inland Empire Mayors Cyber Cup (Mayors Cup). Thanks to grant funding through the IEGO Collaborative, public, non-charter K-12 schools and California Community Colleges in the Inland Empire region (San Bernardino and Riverside counties) are not required to pay a registration fee.</p>
<p>Coaches outside the region and public or charter school teams will need to pay a registration fee of $500 per coach.</p>
<p>Please make your payment through the <a href="${paymentUrl}" rel="noopener noreferrer" target="_blank">Inland Empire Community Foundation Giving Page</a>. Payment options include credit/debit card (VISA, Discover, Mastercard, or American Express) or check. If you have any questions about payments, please contact ${paymentContact.name} at ${paymentContact.email} or at ${paymentContact.phone}.</p>
<p>Once payment is received, you will be sent an email with access to the Coach Dashboard where you will enter your students.</p>
<p>NOTE: There is no limit to the number of students and teams a coach can enter. It is intended that you can offer this to every student in your classes.</p>
<p>Kind regards,</p>
<p>${adminSignature.join('<br>')}</p>`,
    },
    scholarship: {
      subject: 'Mayors Cup Scholarship Request Received',
      body: `<p>Dear {{firstName}},</p>
<p>Thank you for registering for the Inland Empire Mayors Cyber Cup (Mayors Cup). Thanks to grant funding through the IEGO Collaborative, public and non-charter K-12 schools in the Inland Empire region (San Bernardino and Riverside counties) are not required to pay a registration fee.</p>
<p>Coaches outside the region, California community colleges, and public or charter school coaches will need to pay a registration fee of $500 per coach.</p>
<p>We have received your scholarship application and will review it with IEGO. At this time, we have not received any donations to sponsor coaches. While we pursue fund opportunities on our end, please consider these fundraising options directly.</p>
<p><strong>Ask your school for funds.</strong></p>
<p><strong>Ask your local community college through the <a href="https://www.cccco.edu/About-Us/Chancellors-Office/Divisions/Workforce-and-Economic-Development/K12-Strong-Workforce/K12-Pathway-Coordinators" rel="noopener noreferrer" target="_blank">K12 pathway coordinator</a></strong></p>
<p><strong>Ask local businesses to sponsor.</strong></p>
<p><strong>Ask parents to sponsor.</strong></p>
<p><strong>Host a fundraiser with local restaurant, car wash, etc.</strong></p>
<p>If you are successful in raising funds, please let us know so we may update your registration. Once funds are received, or a scholarship approved, you will be sent an email with access to the Coach Dashboard where you will register your students for the competition.</p>
<p>If you have any questions, please email ${adminEmail}</p>
<p>${adminSignature.join('<br>')}</p>`,
    },
    welcome: {
      subject: 'Ready, Set, Go Coaches!!!',
      body: registrationWelcomeHtml,
    },
  } satisfies Record<RegistrationEmailKind, { subject: string; body: string }>,
}
