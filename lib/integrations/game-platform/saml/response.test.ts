// @vitest-environment happy-dom

import { execFileSync } from "node:child_process";
import { generateKeyPairSync, X509Certificate } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { SignedXml } from "xml-crypto";
import {
  SAML_IDP_ENTITY_ID,
  SKILLBIT_ACS_URL,
  SKILLBIT_SP_ENTITY_ID,
} from "./constants";
import { buildSamlResponse, signSamlResponse, type SamlSubject } from "./response";

const protocolNamespace = "urn:oasis:names:tc:SAML:2.0:protocol";
const assertionNamespace = "urn:oasis:names:tc:SAML:2.0:assertion";
const signatureNamespace = "http://www.w3.org/2000/09/xmldsig#";
const now = new Date("2026-01-02T03:04:05.000Z");
const subject: SamlSubject = {
  handle: "cg-ab2cd3",
  firstName: "Example",
  synedUserId: "00000000-0000-4000-8000-000000000001",
};

function parse(xml: string): Document {
  return new DOMParser().parseFromString(xml, "text/xml");
}

function readAttributes(doc: Document): [string | null, string | null][] {
  return Array.from(doc.getElementsByTagName("saml:Attribute"), (attribute) => [
    attribute.getAttribute("Name"),
    attribute.getElementsByTagName("saml:AttributeValue").item(0)?.textContent ?? null,
  ]);
}

describe("buildSamlResponse", () => {
  it("creates an IdP-initiated response with the expected destination and validity window", () => {
    const { xml, responseId } = buildSamlResponse(subject, now);
    const doc = parse(xml);
    const response = doc.documentElement;
    const assertion = doc.getElementsByTagName("saml:Assertion").item(0)!;
    const nameId = doc.getElementsByTagName("saml:NameID").item(0)!;
    const confirmation = doc.getElementsByTagName("saml:SubjectConfirmation").item(0)!;
    const recipient = doc.getElementsByTagName("saml:SubjectConfirmationData").item(0)!;
    const conditions = doc.getElementsByTagName("saml:Conditions").item(0)!;
    const audience = doc.getElementsByTagName("saml:Audience").item(0)!;
    const authn = doc.getElementsByTagName("saml:AuthnStatement").item(0)!;
    const context = doc.getElementsByTagName("saml:AuthnContextClassRef").item(0)!;

    expect(response.namespaceURI).toBe(protocolNamespace);
    expect(response.localName).toBe("Response");
    expect(assertion.namespaceURI).toBe(assertionNamespace);
    expect(response.getAttribute("ID")).toBe(responseId);
    expect(responseId).toMatch(/^_[0-9a-f]{32}$/);
    expect(assertion.getAttribute("ID")).toMatch(/^_[0-9a-f]{32}$/);
    expect(assertion.getAttribute("ID")).not.toBe(responseId);
    expect(buildSamlResponse(subject, now).responseId).not.toBe(responseId);
    expect(response.getAttribute("Version")).toBe("2.0");
    expect(assertion.getAttribute("Version")).toBe("2.0");
    expect(response.getAttribute("Destination")).toBe(SKILLBIT_ACS_URL);
    expect(response.firstElementChild?.textContent).toBe(SAML_IDP_ENTITY_ID);
    expect(assertion.firstElementChild?.textContent).toBe(SAML_IDP_ENTITY_ID);
    expect(doc.getElementsByTagName("samlp:StatusCode").item(0)?.getAttribute("Value"))
      .toBe("urn:oasis:names:tc:SAML:2.0:status:Success");
    expect(nameId.getAttribute("Format")).toBe("urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress");
    expect(nameId.textContent).toBe(`${subject.handle}@cyber-guild.org`);
    expect(audience.textContent).toBe(SKILLBIT_SP_ENTITY_ID);
    expect(confirmation.getAttribute("Method")).toBe("urn:oasis:names:tc:SAML:2.0:cm:bearer");
    expect(recipient.getAttribute("Recipient")).toBe(SKILLBIT_ACS_URL);
    expect(response.hasAttribute("InResponseTo")).toBe(false);
    expect(recipient.hasAttribute("InResponseTo")).toBe(false);
    expect(response.getAttribute("IssueInstant")).toBe(now.toISOString());
    expect(assertion.getAttribute("IssueInstant")).toBe(now.toISOString());
    expect(authn.getAttribute("AuthnInstant")).toBe(now.toISOString());
    expect(authn.getAttribute("SessionIndex")).toMatch(/^_[0-9a-f]{32}$/);
    expect(context.textContent).toBe("urn:oasis:names:tc:SAML:2.0:ac:classes:PasswordProtectedTransport");
    expect(conditions.getAttribute("NotBefore")).toBe("2026-01-02T03:03:05.000Z");
    expect(conditions.getAttribute("NotOnOrAfter")).toBe("2026-01-02T03:09:05.000Z");
    expect(recipient.getAttribute("NotOnOrAfter")).toBe("2026-01-02T03:09:05.000Z");
  });

  it("includes exactly the four approved attributes", () => {
    const { xml } = buildSamlResponse(subject, now);
    expect(readAttributes(parse(xml))).toEqual([
      ["firstName", subject.firstName],
      ["lastName", subject.handle],
      ["email", `${subject.handle}@cyber-guild.org`],
      ["syned_user_id", subject.synedUserId],
    ]);
  });
});

describe("signSamlResponse", () => {
  let keys: Parameters<typeof signSamlResponse>[1];

  beforeAll(() => {
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 3072 });
    const privateKeyPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    // Pass the ephemeral key by stdin to issue a matching certificate for this run.
    const certificatePem = execFileSync("openssl", [
      "req", "-new", "-x509", "-sha256", "-days", "1", "-key", "/dev/stdin",
      "-subj", "/CN=Local SAML test",
    ], { encoding: "utf8", input: privateKeyPem, stdio: ["pipe", "pipe", "pipe"] });
    keys = { privateKeyPem, certificatePem };
  });

  it("signs the response by its ID and places the signature immediately after the issuer", () => {
    const { xml, responseId } = buildSamlResponse(subject, now);
    const signedXml = signSamlResponse(xml, keys);
    const doc = parse(signedXml);
    const signature = doc.getElementsByTagNameNS(signatureNamespace, "Signature").item(0)!;
    const verifier = new SignedXml({ publicCert: keys.certificatePem });
    verifier.loadSignature(signature.outerHTML);

    expect(doc.documentElement.firstElementChild?.localName).toBe("Issuer");
    expect(doc.documentElement.children.item(1)).toBe(signature);
    expect(doc.getElementsByTagNameNS(signatureNamespace, "Signature")).toHaveLength(1);
    expect(doc.getElementsByTagNameNS(signatureNamespace, "Reference").item(0)?.getAttribute("URI"))
      .toBe(`#${responseId}`);
    expect(doc.getElementsByTagNameNS(signatureNamespace, "SignatureMethod").item(0)?.getAttribute("Algorithm"))
      .toBe("http://www.w3.org/2001/04/xmldsig-more#rsa-sha256");
    expect(doc.getElementsByTagNameNS(signatureNamespace, "DigestMethod").item(0)?.getAttribute("Algorithm"))
      .toBe("http://www.w3.org/2001/04/xmlenc#sha256");
    expect(doc.getElementsByTagNameNS(signatureNamespace, "CanonicalizationMethod").item(0)?.getAttribute("Algorithm"))
      .toBe("http://www.w3.org/2001/10/xml-exc-c14n#");
    expect(Array.from(doc.getElementsByTagNameNS(signatureNamespace, "Transform"), (element) =>
      element.getAttribute("Algorithm"),
    )).toEqual([
      "http://www.w3.org/2000/09/xmldsig#enveloped-signature",
      "http://www.w3.org/2001/10/xml-exc-c14n#",
    ]);
    expect(doc.getElementsByTagNameNS(signatureNamespace, "X509Certificate").item(0)?.textContent?.replace(/\s/g, ""))
      .toBe(new X509Certificate(keys.certificatePem).raw.toString("base64"));
    expect(verifier.checkSignature(signedXml)).toBe(true);
  });

  it.each(["O'Brien & <Co>", "Zoë", 'Quoted " example >'])(
    "round-trips a synthetic first name with XML or Unicode characters (%s)",
    (firstName) => {
      const { xml } = buildSamlResponse({ ...subject, firstName }, now);
      const signedXml = signSamlResponse(xml, keys);
      const doc = parse(signedXml);
      const signature = doc.getElementsByTagNameNS(signatureNamespace, "Signature").item(0)!;
      const verifier = new SignedXml({ publicCert: keys.certificatePem });
      verifier.loadSignature(signature.outerHTML);

      expect(readAttributes(doc)).toContainEqual(["firstName", firstName]);
      expect(verifier.checkSignature(signedXml)).toBe(true);
    },
  );

  it("rejects a response whose signed lastName value has changed", () => {
    const { xml } = buildSamlResponse(subject, now);
    const signedXml = signSamlResponse(xml, keys);
    const signature = parse(signedXml).getElementsByTagNameNS(signatureNamespace, "Signature").item(0)!;
    const verifier = new SignedXml({ publicCert: keys.certificatePem });
    verifier.loadSignature(signature.outerHTML);

    const changedXml = signedXml.replace(`>${subject.handle}</`, ">changed-value</");
    expect(changedXml).not.toBe(signedXml);
    expect(verifier.checkSignature(changedXml)).toBe(false);
  });
});
