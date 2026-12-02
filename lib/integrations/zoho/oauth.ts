export interface ZohoOAuthCredentials {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
}

export async function refreshZohoAccessToken(
  accountsUrl: string,
  { clientId, clientSecret, refreshToken }: ZohoOAuthCredentials,
): Promise<string> {
  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    refresh_token: refreshToken,
    grant_type: 'refresh_token',
  });

  let response: Response;
  try {
    const url = new URL('/oauth/v2/token', accountsUrl);
    if (url.protocol !== 'https:' || url.username || url.password) {
      throw new Error('Zoho accounts URL is invalid');
    }
    response = await fetch(url.href, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new Error('Zoho OAuth request failed');
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new Error('Zoho OAuth request failed');
  }

  const data = await response.json().catch(() => null);
  if (typeof data?.access_token !== 'string' || !data.access_token.trim()) {
    throw new Error('Zoho OAuth response was invalid');
  }
  return data.access_token;
}
