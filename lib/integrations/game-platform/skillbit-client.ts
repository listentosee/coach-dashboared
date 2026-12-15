import 'server-only';

import { z, type ZodType, type ZodTypeDef } from 'zod';

import { getJson, type HttpDeps } from './http';

const BASE_URL = 'https://app.skillbit.com/api/external/v1';
const PAGE_LIMIT = 1_000;

export interface SkillbitMember {
  userId: number;
  username: string | null;
  email: string | null;
}

export interface SkillbitSolve {
  id: number;
  points: number | null;
  timestamp: string;
  category: string | null;
  challengeId: number | null;
  challengeName: string | null;
  raw: Record<string, unknown>;
}

export interface SkillbitActivity {
  solves: SkillbitSolve[];
  /** Newest row of any type. */
  latestActivityAt: string | null;
  /** Solve rows without a usable number or time. */
  unreadable: number;
}

export interface SkillbitClient {
  listOrgs(): Promise<Array<{ id: number }>>;
  listActiveMembers(orgId: number): Promise<SkillbitMember[]>;
  listActivity(userId: number): Promise<SkillbitActivity>;
}

const orgSchema = z.object({ id: z.number().int() });
const memberSchema = z.object({
  user_id: z.number().int(),
  username: z.string().nullish(),
  email: z.string().nullish(),
});
// SkillBit has not sent a filled challenge field yet, so an unexpected type becomes null.
const activitySchema = z.object({
  id: z.number().int(),
  timestamp: z.string(),
  points: z.number().int().nullable().catch(null),
  category: z.string().nullable().catch(null),
  challenge_id: z.number().int().nullable().catch(null),
  challenge_name: z.string().nullable().catch(null),
});

/** A time without a zone is UTC, whatever the server's own zone is. */
function toUtcIso(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const time = Date.parse(/(?:z|[+-]\d{2}:?\d{2})$/i.test(value) ? value : `${value}Z`);
  return Number.isNaN(time) ? null : new Date(time).toISOString();
}

export function createSkillbitClient(apiKey: string, deps?: HttpDeps): SkillbitClient {
  async function listAll<T>(path: string, filters: Record<string, string>, item: ZodType<T, ZodTypeDef, unknown>): Promise<T[]> {
    const schema = z.object({ items: z.array(item), pages: z.number().int().nonnegative() });
    const items: T[] = [];
    for (let page = 1, pages = 1; page <= pages; page += 1) {
      const url = new URL(`${BASE_URL}${path}`);
      url.search = new URLSearchParams({ ...filters, page: String(page), limit: String(PAGE_LIMIT) }).toString();
      const body = await getJson({ url, headers: { 'X-API-Key': apiKey }, schema }, deps);
      items.push(...(body.items as T[]));
      pages = body.pages;
    }
    return items;
  }

  return {
    listOrgs: () => listAll('/orgs', {}, orgSchema),

    async listActiveMembers(orgId) {
      const members = await listAll(`/orgs/${orgId}/members`, { status: 'active' }, memberSchema);
      return members.map((member) => ({
        userId: member.user_id, username: member.username ?? null, email: member.email ?? null,
      }));
    },

    async listActivity(userId) {
      const rows = await listAll(`/users/${userId}`, { view: 'activity' }, z.unknown());
      const activity: SkillbitActivity = { solves: [], latestActivityAt: null, unreadable: 0 };
      for (const value of rows) {
        const raw = z.record(z.unknown()).safeParse(value).data;
        const timestamp = toUtcIso(raw?.timestamp);
        if (timestamp && (!activity.latestActivityAt || timestamp > activity.latestActivityAt)) {
          activity.latestActivityAt = timestamp;
        }
        if (raw && raw.type !== 'solve') continue;
        const row = activitySchema.safeParse(raw).data;
        if (!raw || !row || !timestamp) {
          activity.unreadable += 1;
          continue;
        }
        activity.solves.push({
          id: row.id, points: row.points, timestamp, category: row.category,
          challengeId: row.challenge_id, challengeName: row.challenge_name, raw,
        });
      }
      return activity;
    },
  };
}
