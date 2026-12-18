import { randomBytes } from 'node:crypto';
import * as Sentry from '@sentry/nextjs';
import { NextResponse } from 'next/server';
import { apiHandler } from '@/lib/api/handler';
import { AuditLogger } from '@/lib/audit/audit-logger';
import { ApiException } from '@/lib/errors';
import { ensureGameHandle } from '@/lib/identity/game-handle';
import { GAME_HANDLE_PATTERN } from '@/lib/identity/game-handle-format';
import { SKILLBIT_ACS_URL, SKILLBIT_RELAY_STATE } from '@/lib/integrations/game-platform/saml/constants';
import { buildSamlResponse, escapeXml, signSamlResponse, type SamlSubject } from '@/lib/integrations/game-platform/saml/response';
import { assertStudentCoachApproved } from '@/lib/students/coach-approval';
import { logger } from '@/lib/logging/safe-logger';
import { CredentialUnavailableError, readCredential } from '@/lib/secrets';
import { ScopedIdentityUnavailableError } from '@/lib/supabase/scoped-token';
import { createServerClient, getServiceRoleSupabaseClient } from '@/lib/supabase/server';
import { resolveWorkloadRole } from '@/lib/supabase/workload-role';

type WorkloadRole = Awaited<ReturnType<typeof resolveWorkloadRole>>;
type WorkloadClient = ReturnType<typeof getServiceRoleSupabaseClient>;
type LaunchAudit = { user_id?: string; entity_type: 'competitor' | 'coach_profile'; entity_id: string };
type RefusalReason =
  | 'role_mismatch' | 'profile_pending' | 'inactive' | 'account_not_ready'
  | 'credential_unavailable' | 'internal_error';

const SIGN_IN_PATH = '/auth/login';

function homePath(role: WorkloadRole | null) {
  return role === 'coach_student' ? '/student' : '/dashboard';
}

/** The launch control is a page link, so refusals render a page rather than JSON. */
function launchErrorPage(status: number, message: string, href: string, linkText: string) {
  return new NextResponse(`<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Could not open the game</title></head>
<body>
  <main>
    <h1>Could not open the game</h1>
    <p>${escapeXml(message)}</p>
    <p><a href="${escapeXml(href)}">${escapeXml(linkText)}</a></p>
  </main>
</body>
</html>`, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      'Referrer-Policy': 'no-referrer',
    },
  });
}

function refuse(status: number, message: string, reason: RefusalReason, role: WorkloadRole) {
  Sentry.captureMessage('SkillBit launch refused', {
    level: status >= 500 ? 'error' : 'warning',
    tags: { reason, role },
  });
  return launchErrorPage(status, message, homePath(role), 'Back to your dashboard');
}

function accountNotReady(role: WorkloadRole) {
  return refuse(409, 'Your game account is not ready yet.', 'account_not_ready', role);
}

async function launch(
  subject: SamlSubject,
  audit: LaunchAudit,
  role: WorkloadRole,
  supabase: WorkloadClient,
) {
  if (!GAME_HANDLE_PATTERN.test(subject.handle)) return accountNotReady(role);

  const [privateKeyPem, certificatePem] = await Promise.all([
    readCredential('gamePlatformSamlKey', role),
    readCredential('gamePlatformSamlCertificate', role),
  ]);
  const { xml } = buildSamlResponse({ ...subject, firstName: subject.firstName.trim() || subject.handle }, new Date());
  const samlResponse = Buffer.from(signSamlResponse(xml, { privateKeyPem, certificatePem }), 'utf8').toString('base64');

  // The score sync sends a student to the SkillBit organization only after this record exists.
  let recorded = false;
  try {
    const { error } = await supabase.from('activity_logs').insert({
      action: 'game_platform_saml_launch',
      ...audit,
      metadata: { role },
    });
    recorded = !error;
  } catch {
    recorded = false;
  }
  if (!recorded) {
    logger.error('SkillBit launch activity write failed');
    Sentry.captureMessage('SkillBit launch record not written', { level: 'error', tags: { role } });
  }
  if (audit.entity_type === 'competitor') {
    // FERPA 34 CFR 99.32: the signed assertion carries student data to SkillBit.
    await AuditLogger.logDisclosure(supabase, {
      competitorId: audit.entity_id,
      disclosedTo: 'SkillBit game platform (MetaCTF)',
      purpose: "Single sign-on to the SkillBit game platform, and membership in the program's SkillBit organization",
      dataFields: ['first_name', 'game_handle', 'game_handle_email', 'competitor_id'],
    });
  }

  const nonce = randomBytes(18).toString('base64url');
  return new NextResponse(`<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Opening SkillBit</title></head>
<body>
  <form id="skillbit-launch" method="post" action="${escapeXml(SKILLBIT_ACS_URL)}">
    <input type="hidden" name="SAMLResponse" value="${samlResponse}">
    <input type="hidden" name="RelayState" value="${escapeXml(SKILLBIT_RELAY_STATE)}">
    <noscript><button type="submit">Continue to SkillBit</button></noscript>
  </form>
  <script nonce="${nonce}">document.getElementById('skillbit-launch').submit();</script>
</body>
</html>`, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; form-action ${new URL(SKILLBIT_ACS_URL).origin}; base-uri 'none'; frame-ancestors 'none'`,
      'Referrer-Policy': 'no-referrer',
    },
  });
}

export const GET = apiHandler(async () => {
  const session = createServerClient();
  const { data: { user }, error: sessionError } = await session.auth.getUser();
  if (sessionError || !user) {
    return launchErrorPage(401, 'Sign in to enter the game.', SIGN_IN_PATH, 'Sign in');
  }

  let role: WorkloadRole = user.app_metadata?.account_type === 'student' ? 'coach_student' : 'coach_app';
  try {
    role = await resolveWorkloadRole(process.env.NEXT_PUBLIC_DB_SUPABASE_URL!, () => session);
    if ((user.app_metadata?.account_type === 'student') !== (role === 'coach_student')) {
      return refuse(403, 'Could not verify your game account.', 'role_mismatch', role);
    }

    const supabase = getServiceRoleSupabaseClient();
    if (role === 'coach_student') {
      const { data: competitor, error } = await supabase.from('competitors')
        .select('id, game_handle, first_name, status, is_active')
        .eq('auth_user_id', user.id)
        .maybeSingle();
      if (error) throw error;
      if (competitor) await assertStudentCoachApproved(supabase, 'saml_launch', competitor.id);
      if (competitor?.status === 'pending') {
        return refuse(403, 'Finish your profile first.', 'profile_pending', role);
      }
      if (competitor?.is_active === false) {
        return refuse(403, 'Game access is turned off for your account. Ask your coach.', 'inactive', role);
      }
      if (!competitor?.game_handle) return accountNotReady(role);
      return await launch(
        { handle: competitor.game_handle, firstName: competitor.first_name ?? '', synedUserId: competitor.id },
        { entity_type: 'competitor', entity_id: competitor.id },
        role,
        supabase,
      );
    }

    const { data: profile, error } = await supabase.from('profiles')
      .select('id, game_handle, first_name, role')
      .eq('id', user.id)
      .maybeSingle();
    if (error) throw error;
    const expectedProfileRole = role === 'coach_admin' ? 'admin' : 'coach';
    if (profile?.role !== expectedProfileRole) {
      return refuse(403, 'Could not verify your game account.', 'role_mismatch', role);
    }

    const handle = profile.game_handle
      ?? await ensureGameHandle(supabase, { kind: 'coach', id: profile.id }).catch(() => null);
    if (!handle) return accountNotReady(role);
    return await launch(
      { handle, firstName: profile.first_name ?? '', synedUserId: profile.id },
      { user_id: profile.id, entity_type: 'coach_profile', entity_id: profile.id },
      role,
      supabase,
    );
  } catch (error) {
    if (error instanceof ApiException) {
      // The coach-approval gate has already audited and reported the refusal.
      return launchErrorPage(error.status, 'Game access is not available for your account.', homePath(role), 'Back to your dashboard');
    }
    if (error instanceof CredentialUnavailableError || error instanceof ScopedIdentityUnavailableError) {
      return refuse(503, 'Game sign-in is temporarily unavailable.', 'credential_unavailable', role);
    }
    logger.error('SkillBit launch failed', { errorName: error instanceof Error ? error.name : 'Error' });
    return refuse(500, 'Could not start game sign-in.', 'internal_error', role);
  }
});
