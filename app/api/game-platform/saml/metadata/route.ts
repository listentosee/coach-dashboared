import { X509Certificate } from 'node:crypto';
import { NextResponse } from 'next/server';
import { apiHandler } from '@/lib/api/handler';
import { error as apiError } from '@/lib/api/response';
import { SAML_IDP_ENTITY_ID, SAML_IDP_LAUNCH_URL } from '@/lib/integrations/game-platform/saml/constants';
import { escapeXml } from '@/lib/integrations/game-platform/saml/response';
import { CredentialUnavailableError, readCredential } from '@/lib/secrets';
import { createServerClient } from '@/lib/supabase/server';
import { isUserAdmin } from '@/lib/utils/admin-check';

export const GET = apiHandler(async () => {
  const session = createServerClient();
  const { data: { user }, error } = await session.auth.getUser();
  if (error || !user || user.app_metadata?.account_type === 'student' || !await isUserAdmin(session, user.id)) {
    return apiError('FORBIDDEN', 'Administrator access is required.', 403);
  }

  let certificate: string;
  try {
    const pem = await readCredential('gamePlatformSamlCertificate', 'coach_admin');
    certificate = new X509Certificate(pem).raw.toString('base64');
  } catch {
    throw new CredentialUnavailableError();
  }

  const endpoint = escapeXml(SAML_IDP_LAUNCH_URL);
  return new NextResponse(`<?xml version="1.0" encoding="UTF-8"?>
<md:EntityDescriptor xmlns:md="urn:oasis:names:tc:SAML:2.0:metadata"
  xmlns:ds="http://www.w3.org/2000/09/xmldsig#" entityID="${escapeXml(SAML_IDP_ENTITY_ID)}">
  <md:IDPSSODescriptor protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol">
    <md:KeyDescriptor use="signing">
      <ds:KeyInfo><ds:X509Data><ds:X509Certificate>${certificate}</ds:X509Certificate></ds:X509Data></ds:KeyInfo>
    </md:KeyDescriptor>
    <md:NameIDFormat>urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress</md:NameIDFormat>
    <md:SingleSignOnService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect" Location="${endpoint}"/>
    <md:SingleSignOnService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST" Location="${endpoint}"/>
  </md:IDPSSODescriptor>
</md:EntityDescriptor>`, {
    headers: { 'Content-Type': 'application/samlmetadata+xml; charset=utf-8', 'Cache-Control': 'no-store' },
  });
});
