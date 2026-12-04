import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { CredentialUnavailableError, readCredential } from '@/lib/secrets';
import { isBoundedProof, matchesProof, rejectInvalidJsonRequest } from '@/lib/auth/inbound-proof';
import { getServiceRoleSupabaseClient } from '@/lib/supabase/server';
import { sendEmailAlert as sendGridEmailAlert } from '@/lib/integrations/sendgrid/send-email-alert';

const VALID_ALERT_ROLES = new Set(['coach', 'admin']);

const rolesSchema = z.union([z.string(), z.array(z.string())]).nullish();
const requestSchema = z.object({
  dryRun: z.boolean().nullish(),
  coachId: z.string().uuid().nullish(),
  windowMinutes: z.union([z.number(), z.string()]).nullish(),
  force: z.boolean().nullish(),
  roles: rolesSchema,
  audience: rolesSchema,
});

async function requireInternalProof(request: NextRequest) {
  const invalid = rejectInvalidJsonRequest(request);
  if (invalid) {
    const { error } = await invalid.json();
    apiError('INVALID_REQUEST', error, invalid.status);
  }

  const presented = (
    request.headers.get('x-internal-automation-secret') ||
    request.headers.get('x-internal-sync-secret') ||
    request.headers.get('authorization')?.replace(/^Bearer\s+/i, '') ||
    null
  );
  if (!isBoundedProof(presented)) {
    apiError('NOT_AUTHENTICATED', 'Unauthorized', 401);
  }

  try {
    const expected = await readCredential('internalAutomation', 'coach_ingress');
    if (!matchesProof(presented, expected)) {
      apiError('NOT_AUTHENTICATED', 'Unauthorized', 401);
    }
  } catch (error) {
    if (error instanceof CredentialUnavailableError) {
      apiError('CREDENTIAL_UNAVAILABLE', 'Service temporarily unavailable', 503);
    }
    throw error;
  }
}

function normalizeRoles(roles: unknown): Array<'coach' | 'admin'> | null {
  const list = Array.isArray(roles)
    ? roles
    : roles === undefined || roles === null
      ? []
      : [roles];

  const normalized = list
    .map((role) => (typeof role === 'string' ? role.toLowerCase() : ''))
    .filter((role): role is 'coach' | 'admin' => VALID_ALERT_ROLES.has(role));

  // If no explicit roles provided, return null to include all roles (coach + admin)
  return normalized.length > 0 ? normalized : null;
}

function getBaseSiteUrl() {
  const explicit =
    process.env.NEXT_PUBLIC_APP_URL ||
    process.env.NEXT_PUBLIC_SITE_URL ||
    process.env.NEXT_PUBLIC_VERCEL_URL ||
    process.env.VERCEL_URL;

  if (explicit) {
    const normalized = explicit.startsWith('http') ? explicit : `https://${explicit}`;
    return normalized.replace(/\/+$/, '');
  }

  return 'http://localhost:3000';
}

async function sendEmailAlert({
  to,
  firstName,
  unreadCount,
  coachId,
  dashboardUrl,
  messagesCount,
  displayName,
}: {
  to: string;
  firstName: string;
  unreadCount: number;
  coachId: string;
  dashboardUrl: string;
  messagesCount?: number;
  displayName?: string;
}) {
  const response = await sendGridEmailAlert({
    to,
    templateData: {
      name: displayName || firstName || 'Coach',
      dashboard_url: dashboardUrl,
      messages: typeof messagesCount === 'number' ? messagesCount : unreadCount,
    },
    coachId,
  });

  return response;
}

async function processNotifications({
  dryRun,
  coachId,
  windowMinutes,
  force,
  roles,
}: {
  dryRun: boolean;
  coachId: string | null;
  windowMinutes: number;
  force: boolean;
  roles: Array<'coach' | 'admin'> | null;
}) {
  const supabase = getServiceRoleSupabaseClient();

  const { data: candidates, error } = await supabase.rpc('fetch_unread_alert_candidates', {
    p_window_minutes: windowMinutes,
    p_coach_id: coachId,
    p_force: force,
    p_roles: roles && roles.length > 0 ? roles : null,
  });

  if (error) {
    apiError('INTERNAL_ERROR', 'Unable to load notification candidates.', 500);
  }

  const summary: any = {
    dryRun,
    force,
    candidates: candidates?.length ?? 0,
    alertsAttempted: 0,
    emailSent: 0,
    successes: 0,
    failures: 0,
    roles,
    results: [] as Array<any>,
  };

  if (!candidates || candidates.length === 0) {
    return summary;
  }

  const dashboardUrl = `${getBaseSiteUrl()}/dashboard/messages`;

  for (const candidate of candidates) {
    const details: any = {
      coachId: candidate.coach_id,
      unreadCount: candidate.unread_count,
      emailAttempted: false,
      emailSuccess: false,
      errors: [] as string[],
    };

    summary.alertsAttempted += 1;

    if (dryRun) {
      summary.results.push({ ...details, status: 'dry-run' });
      continue;
    }

    const firstName = candidate.first_name || candidate.full_name?.split(' ')?.[0] || 'Coach';
    const alertEmail = candidate.email_alert_address || candidate.email;

    const wantsEmailAlerts = candidate.email_alerts_enabled !== false;

    if (wantsEmailAlerts && alertEmail) {
      details.emailAttempted = true;
      const emailResponse = await sendEmailAlert({
        to: alertEmail,
        firstName,
        unreadCount: candidate.unread_count,
        coachId: candidate.coach_id,
        dashboardUrl,
        messagesCount: candidate.unread_count,
        displayName: candidate.full_name,
      });
      const deliveryError = emailResponse.ok ? null : `Email delivery failed (${emailResponse.status})`;
      if (deliveryError === null) {
        summary.emailSent += 1;
        details.emailSuccess = true;
      } else {
        details.errors.push(deliveryError);
      }
      await supabase
        .from('alert_log')
        .insert({
          coach_id: candidate.coach_id,
          channel: 'email',
          unread_count: candidate.unread_count,
          error_text: deliveryError,
        });
    }

    if (!candidate.email_alerts_enabled) {
      details.errors.push('Coach has all notifications disabled');
    }

    if (!details.emailAttempted) {
      details.errors.push('No eligible channels found for this coach');
    }

    const succeeded = details.emailSuccess;
    if (succeeded) {
      await supabase.rpc('mark_unread_alert_sent', {
        p_coach_id: candidate.coach_id,
        p_unread_count: candidate.unread_count,
      });
      summary.successes += 1;
    } else {
      summary.failures += 1;
    }

    details.status = succeeded ? 'completed' : 'failed';
    summary.results.push(details);
  }

  return summary;
}

export const POST = apiHandler(async (request: NextRequest) => {
  await requireInternalProof(request);

  const body = requestSchema.parse(await request.json().catch(() => request.body ? null : {}));
  const dryRun = body.dryRun ?? false;
  const coachId = body.coachId ?? null;
  const windowMinutes = Number(body.windowMinutes ?? 1440) || 1440;
  const force = body.force ?? false;
  const roles = normalizeRoles(body.roles ?? body.audience);
  const summary = await processNotifications({ dryRun, coachId, windowMinutes, force, roles });

  return NextResponse.json(success(summary));
});

export const GET = apiHandler(async (request: NextRequest) => {
  await requireInternalProof(request);

  const dryRun = request.nextUrl.searchParams.get('dryRun') === 'true';
  const coachId = request.nextUrl.searchParams.get('coachId');
  const windowMinutes = Number(request.nextUrl.searchParams.get('windowMinutes') ?? 1440) || 1440;
  const force = request.nextUrl.searchParams.get('force') === 'true';
  const roleParams = request.nextUrl.searchParams.getAll('role');
  const audienceParam = request.nextUrl.searchParams.get('audience');
  const roles = normalizeRoles(roleParams.length > 0 ? roleParams : audienceParam ? [audienceParam] : undefined);
  const summary = await processNotifications({ dryRun, coachId, windowMinutes, force, roles });

  return NextResponse.json(success(summary));
});
