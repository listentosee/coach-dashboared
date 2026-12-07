import { createHash, randomBytes } from "node:crypto";
import { ensureGameHandle, gameHandleEmail } from "@/lib/identity/game-handle";
import type { AnySupabaseClient } from "@/lib/integrations/game-platform/repository";
import { createUser, listUsers } from "@/lib/supabase/auth-admin";

const activationTokenPattern = /^[A-Za-z0-9_-]{43}$/;
const activationLifetimeMs = 7 * 24 * 60 * 60 * 1000;

export class StudentAccountConflictError extends Error {
  constructor() {
    super("Student account could not be linked");
    this.name = "StudentAccountConflictError";
  }
}

export class StudentActivationDeniedError extends Error {
  constructor() {
    super("Student activation is not allowed");
    this.name = "StudentActivationDeniedError";
  }
}

async function readStudentAuthLink(
  supabase: AnySupabaseClient,
  competitorId: string,
): Promise<string | null> {
  const { data, error } = await supabase
    .from("competitors")
    .select("auth_user_id")
    .eq("id", competitorId)
    .maybeSingle();
  if (error || !data) throw new Error("Student account is unavailable");
  return data.auth_user_id;
}

async function resolveRegisteredStudent(email: string): Promise<string> {
  const perPage = 100;
  for (let page = 1; ; page++) {
    const { data, error } = await listUsers({ page, perPage });
    if (error) throw new Error("Student account lookup failed");
    const account = data.users.find((user) => user.email === email);
    if (account?.app_metadata?.account_type === "student") return account.id;
    if (account || !data.users.length || data.nextPage === null) break;
  }
  throw new StudentAccountConflictError();
}

export async function provisionStudentAccount(
  supabase: AnySupabaseClient,
  competitorId: string,
): Promise<{ authUserId: string; handle: string }> {
  const handle = await ensureGameHandle(supabase, { kind: "competitor", id: competitorId });
  const existing = await readStudentAuthLink(supabase, competitorId);
  if (existing) return { authUserId: existing, handle };

  const email = gameHandleEmail(handle);
  const { data, error } = await createUser({
    email,
    email_confirm: true,
    app_metadata: { account_type: "student" },
  });
  let authUserId: string;
  if (error) {
    const alreadyRegistered = error.code === "email_exists"
      || error.code === "user_already_exists"
      || /^a user with this email address has already been registered\.?$/i.test(error.message);
    if (!alreadyRegistered) throw new Error("Student account creation failed");
    authUserId = await resolveRegisteredStudent(email);
  } else {
    if (!data.user?.id) throw new Error("Student account creation failed");
    authUserId = data.user.id;
  }

  const linked = await supabase
    .from("competitors")
    .update({ auth_user_id: authUserId })
    .eq("id", competitorId)
    .is("auth_user_id", null)
    .select("auth_user_id")
    .maybeSingle();
  if (linked.error?.code === "23505") throw new StudentAccountConflictError();
  if (linked.error) throw new Error("Student account could not be linked");
  const saved = linked.data ? linked.data.auth_user_id : await readStudentAuthLink(supabase, competitorId);
  if (saved !== authUserId) throw new StudentAccountConflictError();
  return { authUserId, handle };
}

function hashActivationToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export async function issueActivationToken(
  supabase: AnySupabaseClient,
  competitorId: string,
): Promise<{ token: string; expiresAt: string }> {
  if (!await readStudentAuthLink(supabase, competitorId)) throw new Error("Student account is unavailable");

  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + activationLifetimeMs).toISOString();
  const { error } = await supabase.from("student_activations").insert({
    competitor_id: competitorId,
    token_hash: hashActivationToken(token),
    expires_at: expiresAt,
  });
  if (error?.code === "42501") throw new StudentActivationDeniedError();
  if (error) throw new Error("Could not issue student activation");
  return { token, expiresAt };
}

export async function redeemActivationToken(
  supabase: AnySupabaseClient,
  rawToken: string,
): Promise<{ competitorId: string; authUserId: string } | null> {
  if (!activationTokenPattern.test(rawToken)) return null;

  const { data, error } = await supabase
    .from("student_activations")
    // PostgreSQL casts "now" to the transaction timestamp in the value and filter.
    .update({ used_at: "now" })
    .eq("token_hash", hashActivationToken(rawToken))
    .is("used_at", null)
    .gt("expires_at", "now")
    .select("competitor_id,competitors(auth_user_id)")
    .maybeSingle()
    .overrideTypes<{
      competitor_id: string;
      competitors: { auth_user_id: string | null } | null;
    }, { merge: false }>();
  if (error) throw new Error("Could not redeem student activation");

  const authUserId = data?.competitors?.auth_user_id;
  return authUserId ? { competitorId: data.competitor_id, authUserId } : null;
}
