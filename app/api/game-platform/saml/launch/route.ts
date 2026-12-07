import { randomBytes } from 'node:crypto';
import { NextResponse } from 'next/server';
import { apiHandler } from '@/lib/api/handler';
import { error as apiError } from '@/lib/api/response';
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

function accountNotReady() {
  return apiError('CONFLICT', 'Your game account is not ready yet.', 409);
}

async function launch(subject: SamlSubject, role: WorkloadRole, supabase: WorkloadClient) {
  if (!GAME_HANDLE_PATTERN.test(subject.handle)) return accountNotReady();

  const [privateKeyPem, certificatePem] = await Promise.all([
    readCredential('gamePlatformSamlKey', role),
    readCredential('gamePlatformSamlCertificate', role),
  ]);
  const { xml } = buildSamlResponse(subject, new Date());
  const samlResponse = Buffer.from(signSamlResponse(xml, { privateKeyPem, certificatePem }), 'utf8').toString('base64');

  try {
    const { error } = await supabase.from('activity_logs').insert({ action: 'game_platform_saml_launch' });
    if (error) logger.error('SkillBit launch activity write failed');
  } catch {
    logger.error('SkillBit launch activity write failed');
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
  try {
    const session = createServerClient();
    const { data: { user }, error: sessionError } = await session.auth.getUser();
    if (sessionError || !user) return apiError('NOT_AUTHENTICATED', 'Sign in to enter the game.', 401);

    const role = await resolveWorkloadRole(process.env.NEXT_PUBLIC_DB_SUPABASE_URL!, () => session);
    if ((user.app_metadata?.account_type === 'student') !== (role === 'coach_student')) {
      return apiError('FORBIDDEN', 'Could not verify your game account.', 403);
    }

    const supabase = getServiceRoleSupabaseClient();
    if (role === 'coach_student') {
      const { data: competitor, error } = await supabase.from('competitors')
        .select('id, game_handle, first_name, status')
        .eq('auth_user_id', user.id)
        .maybeSingle();
      if (error) throw error;
      if (competitor) await assertStudentCoachApproved(supabase, 'saml_launch', competitor.id);
      if (competitor?.status === 'pending') return apiError('FORBIDDEN', 'Finish your profile first.', 403);
      if (!competitor?.game_handle) return accountNotReady();
      return await launch({
        handle: competitor.game_handle, firstName: competitor.first_name ?? '', synedUserId: competitor.id,
      }, role, supabase);
    }

    const { data: profile, error } = await supabase.from('profiles')
      .select('id, game_handle, first_name, role')
      .eq('id', user.id)
      .maybeSingle();
    if (error) throw error;
    const expectedProfileRole = role === 'coach_admin' ? 'admin' : 'coach';
    if (profile?.role !== expectedProfileRole) {
      return apiError('FORBIDDEN', 'Could not verify your game account.', 403);
    }

    const handle = profile.game_handle
      ?? await ensureGameHandle(supabase, { kind: 'coach', id: profile.id }).catch(() => null);
    if (!handle) return accountNotReady();
    return await launch({ handle, firstName: profile.first_name ?? '', synedUserId: profile.id }, role, supabase);
  } catch (error) {
    if (error instanceof ApiException) throw error;
    if (error instanceof CredentialUnavailableError || error instanceof ScopedIdentityUnavailableError) {
      return apiError('CREDENTIAL_UNAVAILABLE', 'Game sign-in is temporarily unavailable.', 503);
    }
    logger.error('SkillBit launch failed', { errorName: error instanceof Error ? error.name : 'Error' });
    return apiError('INTERNAL_ERROR', 'Could not start game sign-in.', 500);
  }
});
