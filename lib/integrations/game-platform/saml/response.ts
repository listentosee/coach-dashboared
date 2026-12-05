import { randomBytes } from "node:crypto";
import { SignedXml } from "xml-crypto";
import { SAML_IDP_ENTITY_ID, SKILLBIT_ACS_URL, SKILLBIT_SP_ENTITY_ID } from "./constants";

const protocolNamespace = "urn:oasis:names:tc:SAML:2.0:protocol";
const assertionNamespace = "urn:oasis:names:tc:SAML:2.0:assertion";
const responseXPath = `/*[local-name()='Response' and namespace-uri()='${protocolNamespace}']`;
const issuerXPath = `${responseXPath}/*[local-name()='Issuer' and namespace-uri()='${assertionNamespace}']`;
const exclusiveCanonicalization = "http://www.w3.org/2001/10/xml-exc-c14n#";
const minuteMs = 60_000;

export type SamlSubject = {
  handle: string;
  firstName: string;
  synedUserId: string;
};

export function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

export function buildSamlResponse(subject: SamlSubject, now: Date): { xml: string; responseId: string } {
  const responseId = `_${randomBytes(16).toString("hex")}`;
  const assertionId = escapeXml(`_${randomBytes(16).toString("hex")}`);
  const issued = escapeXml(now.toISOString());
  const notBefore = escapeXml(new Date(now.getTime() - minuteMs).toISOString());
  const expires = escapeXml(new Date(now.getTime() + 5 * minuteMs).toISOString());
  const issuer = escapeXml(SAML_IDP_ENTITY_ID);
  const acs = escapeXml(SKILLBIT_ACS_URL);
  const audience = escapeXml(SKILLBIT_SP_ENTITY_ID);
  const handle = escapeXml(subject.handle);
  const email = escapeXml(`${subject.handle}@cyber-guild.org`);
  const firstName = escapeXml(subject.firstName);
  const synedUserId = escapeXml(subject.synedUserId);

  const xml = `<samlp:Response xmlns:samlp="${escapeXml(protocolNamespace)}" xmlns:saml="${escapeXml(assertionNamespace)}"
  ID="${escapeXml(responseId)}" Version="2.0" IssueInstant="${issued}" Destination="${acs}">
  <saml:Issuer>${issuer}</saml:Issuer>
  <samlp:Status>
    <samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success"/>
  </samlp:Status>
  <saml:Assertion ID="${assertionId}" Version="2.0" IssueInstant="${issued}">
    <saml:Issuer>${issuer}</saml:Issuer>
    <saml:Subject>
      <saml:NameID Format="urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress">${email}</saml:NameID>
      <saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer">
        <saml:SubjectConfirmationData Recipient="${acs}" NotOnOrAfter="${expires}"/>
      </saml:SubjectConfirmation>
    </saml:Subject>
    <saml:Conditions NotBefore="${notBefore}" NotOnOrAfter="${expires}">
      <saml:AudienceRestriction>
        <saml:Audience>${audience}</saml:Audience>
      </saml:AudienceRestriction>
    </saml:Conditions>
    <saml:AuthnStatement AuthnInstant="${issued}" SessionIndex="${assertionId}">
      <saml:AuthnContext>
        <saml:AuthnContextClassRef>urn:oasis:names:tc:SAML:2.0:ac:classes:PasswordProtectedTransport</saml:AuthnContextClassRef>
      </saml:AuthnContext>
    </saml:AuthnStatement>
    <saml:AttributeStatement>
      <saml:Attribute Name="firstName"><saml:AttributeValue>${firstName}</saml:AttributeValue></saml:Attribute>
      <saml:Attribute Name="lastName"><saml:AttributeValue>${handle}</saml:AttributeValue></saml:Attribute>
      <saml:Attribute Name="email"><saml:AttributeValue>${email}</saml:AttributeValue></saml:Attribute>
      <saml:Attribute Name="syned_user_id"><saml:AttributeValue>${synedUserId}</saml:AttributeValue></saml:Attribute>
    </saml:AttributeStatement>
  </saml:Assertion>
</samlp:Response>`;

  return { xml, responseId };
}

/** Signs XML produced by buildSamlResponse. */
export function signSamlResponse(
  xml: string,
  keys: { privateKeyPem: string; certificatePem: string },
): string {
  const signer = new SignedXml({
    idAttribute: "ID",
    privateKey: keys.privateKeyPem,
    publicCert: keys.certificatePem,
    signatureAlgorithm: "http://www.w3.org/2001/04/xmldsig-more#rsa-sha256",
    canonicalizationAlgorithm: exclusiveCanonicalization,
  });
  signer.addReference({
    xpath: responseXPath,
    transforms: ["http://www.w3.org/2000/09/xmldsig#enveloped-signature", exclusiveCanonicalization],
    digestAlgorithm: "http://www.w3.org/2001/04/xmlenc#sha256",
  });
  signer.computeSignature(xml, { location: { reference: issuerXPath, action: "after" } });
  return signer.getSignedXml();
}
