import {
  feeOptions, isAssistantMeta, paymentChoiceOptions, type RegistrationMetaV2, type StoredRegistrationMeta,
} from '@/lib/validation/coach-registration'

export const MONDAY_COACH_COLUMNS = {
  firstName: 'text_mktt5k6q',
  lastName: 'text_mktt59zh',
  email: 'text_mkttf3pv',
  phone: 'phone',
  schoolName: 'text_mkttvm6j',
  schoolRelation: 'board_relation_mktt2wjr',
  organization: 'text',
  street: 'text_mktt1k86',
  city: 'text_mkttvb24',
  state: 'text_mkttdfpj',
  zip: 'text_mkttdvrk',
  region: 'text_mktvd29t',
  alternateAddress: 'text_mkttw6qp',
  participatedBefore: 'text_mktzc1y9',
  participationYears: 'dropdown_mktvb7nm',
  experience: 'dropdown_mktzzsav',
  allStudentsOver18: 'boolean_mkv78cb7',
  liveScanCompleted: 'boolean_mkv7bk75',
  mandatedReporterCompleted: 'boolean_mkv7e582',
  feeOption: 'text_mktzba06',
  paymentChoice: 'text_mktza4ca',
  scholarshipAmount: 'text_mktz10ba',
  scholarshipReason: 'text_mktzk7y2',
  otherFunding: 'text_mktzz749',
  comments: 'text4',
  formState: 'dropdown_mkwhth7p',
  status: 'status5',
} as const;

export type MondayCoachRecord = {
  email: string;
  firstName: string;
  lastName: string;
  fullName: string;
  mobileNumber: string;
  liveScanCompleted: boolean;
  mandatedReporterCompleted: boolean;
  meta: StoredRegistrationMeta;
  /** The head coach's school or organization, for a registration from the assistant form. */
  organizationName?: string;
  organizationIsSchool?: boolean;
  mondayCoachId?: string | null;
};

export function coachStatusLabel(meta: RegistrationMetaV2): 'Submitted' | 'Payment' | 'Scholarship' {
  if (meta.fee_option === feeOptions[0]) return 'Submitted';
  if (meta.payment_choice === paymentChoiceOptions[0]) return 'Scholarship';
  return 'Payment';
}

export const MONDAY_COACH_STATUS_LABELS = {
  Submitted: 'Form Submision',
  Scholarship: 'Scholarship Approval',
  Payment: 'Payment Confirmation Needed',
} as const;

export function toMondayPhone(raw: string): { phone: string; countryShortName: 'US' } | null {
  const number = raw.trim();
  if (!/^(?:\+?1[ .-]*)?(?:\(\d{3}\)|\d{3})[ .-]*\d{3}[ .-]*\d{4}$/.test(number)) return null;
  return { phone: '+1' + number.replace(/\D/g, '').slice(-10), countryShortName: 'US' };
}

export type MondayCoachRegistrationOptions = { assistant?: boolean };

export function buildCoachColumnValues(
  input: MondayCoachRecord,
  operation: 'create' | 'update' = 'create',
  { assistant = false }: MondayCoachRegistrationOptions = {},
): Record<string, unknown> {
  const columns = MONDAY_COACH_COLUMNS;
  // The assistant form stores only the safeguard answer; the rest stays empty.
  const meta = isAssistantMeta(input.meta) ? undefined : input.meta;
  const address = meta?.school ?? meta?.organization;
  const inherited = meta ? undefined : input.organizationName;
  const text = {
    [columns.firstName]: input.firstName,
    [columns.lastName]: input.lastName,
    [columns.email]: input.email.trim().toLowerCase(),
    [columns.schoolName]: meta?.school?.name ?? (input.organizationIsSchool ? inherited : undefined),
    [columns.organization]: meta?.organization?.name ?? (input.organizationIsSchool ? undefined : inherited),
    [columns.street]: address?.street,
    [columns.city]: address?.city,
    [columns.state]: meta?.school?.state,
    [columns.zip]: address?.zip,
    [columns.region]: meta?.school?.region,
    [columns.alternateAddress]: meta?.alternate_address,
    ...(meta && { [columns.participatedBefore]: meta.participated_before ? 'Yes' : 'No' }),
    ...(!assistant && meta && {
      [columns.feeOption]: meta.fee_option,
      [columns.paymentChoice]: meta.payment_choice,
      [columns.scholarshipAmount]: meta.scholarship?.amount,
      [columns.scholarshipReason]: meta.scholarship?.reason,
      [columns.otherFunding]: meta.scholarship?.other_funding,
    }),
    [columns.comments]: meta?.comments,
  };
  const values: Record<string, unknown> = {};
  for (const [column, value] of Object.entries(text)) {
    const trimmed = value?.trim();
    if (trimmed) values[column] = trimmed;
  }

  if (meta?.school?.monday_school_id) {
    values[columns.schoolRelation] = { item_ids: [meta.school.monday_school_id] };
  }

  const phone = toMondayPhone(input.mobileNumber);
  if (phone) values[columns.phone] = phone;
  if (meta?.participation_years?.length) values[columns.participationYears] = { labels: meta.participation_years };
  if (meta) values[columns.experience] = { labels: meta.experience };
  if (input.meta.all_students_over_18) values[columns.allStudentsOver18] = { checked: 'true' };
  if (input.liveScanCompleted) values[columns.liveScanCompleted] = { checked: 'true' };
  if (input.mandatedReporterCompleted) values[columns.mandatedReporterCompleted] = { checked: 'true' };
  const formState = assistant || !meta ? 'Submitted' : coachStatusLabel(meta);
  values[columns.formState] = { labels: [formState] };
  values[columns.status] = { label: assistant ? 'Ast. Coach' : MONDAY_COACH_STATUS_LABELS[formState] };

  // Monday accepts null for the mapped text, phone, dropdown, checkbox and connect boards columns.
  if (operation === 'update') {
    for (const column of Object.values(columns)) {
      if (column !== columns.email && !Object.hasOwn(values, column)) values[column] = null;
    }
  }
  return values;
}
