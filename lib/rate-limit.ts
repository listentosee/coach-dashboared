// Simple in-memory sliding window rate limiter.
// Good enough for single-instance Vercel deployments.
// Upgrade to @upstash/ratelimit for distributed limiting.

interface RateLimitEntry {
  timestamps: number[];
}

const store = new Map<string, RateLimitEntry>();

// Clean old entries every 5 minutes
if (typeof globalThis !== 'undefined') {
  setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of store.entries()) {
      entry.timestamps = entry.timestamps.filter(t => now - t < 3600000);
      if (entry.timestamps.length === 0) store.delete(key);
    }
  }, 300000).unref?.();
}

export interface RateLimitConfig {
  maxRequests: number;
  windowMs: number;
}

export function checkRateLimit(
  identifier: string,
  config: RateLimitConfig
): { allowed: boolean; remaining: number; resetMs: number } {
  const now = Date.now();
  const entry = store.get(identifier) || { timestamps: [] };

  // Remove timestamps outside the window
  entry.timestamps = entry.timestamps.filter(t => now - t < config.windowMs);

  if (entry.timestamps.length >= config.maxRequests) {
    const oldest = entry.timestamps[0];
    return {
      allowed: false,
      remaining: 0,
      resetMs: oldest + config.windowMs - now,
    };
  }

  entry.timestamps.push(now);
  store.set(identifier, entry);

  return {
    allowed: true,
    remaining: config.maxRequests - entry.timestamps.length,
    resetMs: config.windowMs,
  };
}

// Pre-configured limits for different endpoint classes
export const RATE_LIMITS = {
  contact: { maxRequests: 5, windowMs: 3600000 },           // 5/hour per IP
  feedback: { maxRequests: 10, windowMs: 3600000 },         // 10/hour per user
  chat: { maxRequests: 60, windowMs: 60000 },               // 60/minute per user
  stripe: { maxRequests: 10, windowMs: 60000 },             // 10/minute per user
  auth: { maxRequests: 10, windowMs: 60000 },               // 10/minute per IP
  // Custom-topic creation - Pro is unlimited on session count, but each
  // custom topic costs a Haiku classifier call + DB insert + downstream
  // embedding work, so cap the burst.
  topicCreate: { maxRequests: 5, windowMs: 60000 },         // 5/minute per user
  // Promo code redemption — keyed per user. Limits brute-force discovery of
  // valid codes (the redeem RPC distinguishes "no such code" from "already
  // redeemed", which is information an attacker can use to enumerate the
  // codespace). 5 attempts / 10 min is more than any legit user needs.
  promoRedeem: { maxRequests: 5, windowMs: 600000 },        // 5/10min per user
  // Anonymous campaign-visit beacon — keyed per IP. One beacon per
  // (session, slug) client-side; the cap bounds scripted abuse while
  // allowing genuine multi-campaign browsing.
  campaignVisit: { maxRequests: 30, windowMs: 3600000 },    // 30/hour per IP
  // Door-derivation warn alert (PAT-DOORACCESS-0001) — keyed per
  // (reason, route, door), NOT per user. This is instrumentation, not a
  // gate: once routes adopt resolveRequestDoor an unattested caller would
  // otherwise write one log_scan_alerts row per request. One row per
  // minute per key is enough to measure the warn phase without unbounded
  // table growth or a serialized INSERT on every request.
  doorAuthWarn: { maxRequests: 1, windowMs: 60000 },        // 1/minute per (reason, route, door)
  // Access-source alerts (PAT-TELEMSRC-0001) — keyed per (reason, SESSION),
  // not per user. Same shape and same reasoning as doorAuthWarn: the
  // conditions are sticky (a session with no bound context, or with an
  // unreadable envelope, stays that way until someone re-binds it) and the
  // client retries turns, so an unguarded insert would write one
  // log_scan_alerts row per keystroke-turn for one broken session and bury
  // every other finding under it. Keyed by reason as well as session so the
  // two conditions cannot suppress each other.
  //
  // Like every limit in this file the window is IN-PROCESS, so "1/minute"
  // bounds one warm instance, not the platform: N instances can each write
  // their own row per minute for the same session. That bounds the storm; it
  // does not eliminate it. Distributed limiting is the file-level upgrade
  // noted at the top, not a per-key fix.
  telemetrySource: { maxRequests: 1, windowMs: 60000 },     // 1/minute per (reason, session), per instance
  // The `spar_hold` alert (a failed read on the usage path): a learner retries,
  // so one row per attempt would bury every other finding. Keyed per learner;
  // in-process like every limit here.
  sparHoldAlert: { maxRequests: 1, windowMs: 60000 },       // 1/minute per learner, per instance
  // DB token broker (PAT-SVCAUTH-0001) — keyed per VERIFIED service id, checked
  // after the assertion verifies. Keying on the unverified `iss` would let
  // anyone who can reach the endpoint lock a real service out of its token
  // refresh. A service refreshes about once every 4 minutes per replica, so 10
  // a minute leaves ample room for restarts and backoff retries.
  serviceDbToken: { maxRequests: 10, windowMs: 60000 },     // 10/minute per verified service id
  // DB token broker pre-parse limit (PAT-SVCAUTH-0001, ruling 12) — keyed per
  // client IP, checked BEFORE any parse, database read or alert write, so
  // unauthenticated junk is bounded. Not RATE_LIMITS.auth: every Railway
  // service and replica can share one egress IP, so a 10/min budget there
  // would starve legitimate refreshes. Same window shape as auth.
  serviceBroker: { maxRequests: 120, windowMs: 60000 },     // 120/minute per client IP
  // Tool-token issuer (PAT-SVCAUTH-0001, ruling 13) — keyed per VERIFIED
  // service id after the assertion verifies, as serviceDbToken. ln-tool-vm
  // tokens are minted per tool-vm call (the engine caches one per scope for
  // ~45 s), so the budget is the broker's per-IP shape, not the DB refresh's 10.
  // The per-IP pre-limit reuses serviceBroker under its own key prefix.
  serviceToolToken: { maxRequests: 120, windowMs: 60000 },  // 120/minute per verified service id
  // Anonymous front desk — all four desk routes (POST /api/front-desk,
  // /api/doors/[door]/front-desk, and each one's /request; PAT-DOORACCESS-0001
  // carve-out), one shared bucket keyed per client IP under
  // `front-desk:ip:<ip>`: core's own embed page calls them from the visitor's
  // browser, so the IP is the visitor's. The caller has no account and a
  // request stores a row, so the cap bounds scripted abuse while leaving room
  // for a visitor who rephrases a few times.
  frontDesk: { maxRequests: 60, windowMs: 3600000 },        // 60/hour per IP — shared by the hub desk and every door desk; Turnstile's single-use token is the per-human gate
} as const;
