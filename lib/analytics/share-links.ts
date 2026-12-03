import 'server-only';

import crypto from 'node:crypto';
import { z } from 'zod';
import { createScopedServerClient } from '@/lib/supabase/scoped-server';

const shareToken = z.string().regex(/^[a-f0-9]{48}$/);
const shareLink = z.object({
  id: z.string().uuid(),
  report_type: z.literal('analytics_donor'),
  expires_at: z.string().datetime({ offset: true }),
  max_uses: z.number().int().min(1).max(500),
  use_count: z.number().int().nonnegative(),
  last_used_at: z.string().nullable(),
  revoked_at: z.string().nullable(),
  created_by: z.string().uuid().nullable(),
  created_at: z.string(),
}).strict();
const redemptionReceipt = z.discriminatedUnion('outcome', [
  z.object({ report_type: z.null(), outcome: z.literal('missing') }).strict(),
  z.object({
    report_type: z.literal('analytics_donor'),
    outcome: z.enum(['revoked', 'expired', 'exhausted', 'valid']),
  }).strict(),
]);

function tokenDigest(token: string) {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

function buildAnalyticsShareUrl(baseUrl: string, token: string) {
  return `${baseUrl.replace(/\/$/, '')}/shared/analytics/${token}`;
}

export async function createAnalyticsShareLink(options: {
  createdBy: string;
  expiresInDays?: number | null;
  maxUses?: number | null;
  baseUrl?: string;
}) {
  const token = crypto.randomBytes(24).toString('hex');
  const maxUses = options.maxUses ?? 25;
  const admin = await createScopedServerClient('coach_admin');
  const { data, error } = await admin.rpc('admin_create_analytics_share_link', {
    p_actor: options.createdBy,
    p_token_digest: tokenDigest(token),
    p_expires_in_days: options.expiresInDays ?? 30,
    p_max_uses: maxUses,
  });
  const link = shareLink.safeParse(data);
  if (error || !link.success || link.data.created_by !== options.createdBy || link.data.max_uses !== maxUses) {
    throw new Error('Failed to create analytics share link');
  }
  const baseUrl = options.baseUrl ?? (process.env.NEXT_PUBLIC_APP_URL || 'https://coach.cyber-guild.org');
  return { link: link.data, url: buildAnalyticsShareUrl(baseUrl, token) };
}

export async function redeemAnalyticsShareLink(token: string) {
  if (!shareToken.safeParse(token).success) return 'missing';

  const app = await createScopedServerClient('coach_app');
  const { data, error } = await app.rpc('analytics_share_link_redeem', { p_token_digest: tokenDigest(token) });
  const receipt = redemptionReceipt.safeParse(data);
  if (error || !receipt.success) throw new Error('Failed to redeem analytics share link');
  return receipt.data.outcome;
}
