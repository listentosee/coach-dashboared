import { execFileSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';

export function makeSamlFixtureKeys() {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 3072 });
  const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const certificatePem = execFileSync('openssl', [
    'req', '-new', '-x509', '-sha256', '-days', '1', '-key', '/dev/stdin', '-subj', '/CN=Local SAML fixture',
  ], { encoding: 'utf8', input: privateKeyPem, stdio: ['pipe', 'pipe', 'pipe'] });
  return { privateKeyPem, certificatePem };
}
