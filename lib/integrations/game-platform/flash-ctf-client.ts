import 'server-only';

import { z } from 'zod';

import { GamePlatformError, getJson, type HttpDeps } from './http';

const PROGRESS_URL = 'https://api.metactf.com/integrations/syned/v1/scores/get_flash_ctf_progress';

const solveSchema = z.object({
  challenge_solve_id: z.number(),
  challenge_id: z.number(),
  challenge_title: z.string(),
  challenge_points: z.number(),
  challenge_category: z.string(),
  timestamp_unix: z.number(),
  challenge_retired: z.boolean(),
  nist_nice_work_roles: z.array(z.string()),
});

const progressSchema = z.object({
  // Accounts created at sign-in may not carry our student ID.
  syned_user_id: z.string().nullish(),
  flash_ctfs: z.array(z.object({
    flash_ctf_name: z.string(),
    flash_ctf_time_start_unix: z.number(),
    flash_ctf_time_end_unix: z.number().optional(),
    challenges_solved: z.number(),
    points_earned: z.number(),
    max_points_possible: z.number().optional(),
    rank: z.number(),
    challenge_solves: z.array(solveSchema),
  })),
});

export type FlashCtfProgress = z.infer<typeof progressSchema>;

export interface FlashCtfClient {
  /** Null when MetaCTF has no Flash CTF record for the address. */
  getProgressByEmail(email: string): Promise<FlashCtfProgress | null>;
}

export function createFlashCtfClient(token: string, deps?: HttpDeps): FlashCtfClient {
  return {
    async getProgressByEmail(email) {
      const url = new URL(PROGRESS_URL);
      url.searchParams.set('email', email);
      try {
        return await getJson({ url, headers: { Authorization: `Bearer ${token}` }, schema: progressSchema }, deps);
      } catch (error) {
        if (error instanceof GamePlatformError && error.kind === 'not_found') return null;
        throw error;
      }
    },
  };
}
