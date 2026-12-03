import { refreshZohoAccessToken } from '@/lib/integrations/zoho/oauth';
import { readCredential } from '@/lib/secrets';

export async function getZohoAccessToken() {
  const [clientId, clientSecret, refreshToken] = await Promise.all([
    readCredential('zohoClientId', 'coach_app'),
    readCredential('zohoClientSecret', 'coach_app'),
    readCredential('zohoRefreshToken', 'coach_app'),
  ]);

  return refreshZohoAccessToken(process.env.ZOHO_ACCOUNTS_URL ?? '', {
    clientId, clientSecret, refreshToken,
  });
}
