import { createHash } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  issueActivationToken,
  provisionStudentAccount,
  redeemActivationToken,
  StudentAccountConflictError,
  StudentActivationDeniedError,
} from "./account";

const { createUser, listUsers, ensureGameHandle } = vi.hoisted(() => ({
  createUser: vi.fn(),
  listUsers: vi.fn(),
  ensureGameHandle: vi.fn(),
}));

vi.mock("@/lib/supabase/auth-admin", () => ({ createUser, listUsers }));
vi.mock("@/lib/identity/game-handle", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/identity/game-handle")>(),
  ensureGameHandle,
}));

const competitorId = "00000000-0000-4000-8000-000000000011";
const authUserId = "00000000-0000-4000-8000-000000000012";
const handle = "cg-ab2cd3";
const email = `${handle}@cyber-guild.org`;
const rawToken = Buffer.alloc(32, 1).toString("base64url");
const tokenHash = createHash("sha256").update(rawToken).digest("hex");

function makeDatabase() {
  const fetchRequest = vi.fn<typeof fetch>();
  const supabase = createClient("https://db.example.invalid", "synthetic-unit-test-key", {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: fetchRequest },
  });
  return { fetchRequest, supabase };
}

// postgrest-js 2.x sends maybeSingle() as a list request for every method and
// checks the row count itself, so PostgREST answers with an array.
function noRows(): Response {
  return Response.json([]);
}

beforeEach(() => {
  vi.resetAllMocks();
  ensureGameHandle.mockResolvedValue(handle);
});

describe("provisionStudentAccount", () => {
  it("creates a passwordless student with the handle email and links once across two calls", async () => {
    const { fetchRequest, supabase } = makeDatabase();
    fetchRequest
      .mockResolvedValueOnce(Response.json([{ auth_user_id: null }]))
      .mockResolvedValueOnce(Response.json([{ auth_user_id: authUserId }]))
      .mockResolvedValueOnce(Response.json([{ auth_user_id: authUserId }]));
    createUser.mockResolvedValue({ data: { user: { id: authUserId } }, error: null });

    await expect(provisionStudentAccount(supabase, competitorId)).resolves.toEqual({ authUserId, handle });
    await expect(provisionStudentAccount(supabase, competitorId)).resolves.toEqual({ authUserId, handle });

    expect(ensureGameHandle).toHaveBeenCalledWith(supabase, { kind: "competitor", id: competitorId });
    expect(createUser).toHaveBeenCalledTimes(1);
    expect(createUser).toHaveBeenCalledWith({
      email,
      email_confirm: true,
      app_metadata: { account_type: "student" },
    });
    const [request, init] = fetchRequest.mock.calls[1];
    const url = new URL(String(request));
    expect(url.pathname).toBe("/rest/v1/competitors");
    expect(url.searchParams.get("id")).toBe(`eq.${competitorId}`);
    expect(url.searchParams.get("auth_user_id")).toBe("is.null");
    expect(init).toMatchObject({ method: "PATCH", body: JSON.stringify({ auth_user_id: authUserId }) });
    expect(listUsers).not.toHaveBeenCalled();
  });

  it("recovers a reserved student account after a duplicate email response", async () => {
    const { fetchRequest, supabase } = makeDatabase();
    fetchRequest
      .mockResolvedValueOnce(Response.json([{ auth_user_id: null }]))
      .mockResolvedValueOnce(Response.json([{ auth_user_id: authUserId }]));
    createUser.mockResolvedValue({ data: { user: null }, error: { code: "email_exists" } });
    listUsers.mockResolvedValueOnce({
      data: { users: [{ email: "different@example.invalid" }], nextPage: 2 },
      error: null,
    });
    listUsers.mockResolvedValueOnce({
      data: { users: [{ id: authUserId, email, app_metadata: { account_type: "student" } }], nextPage: null },
      error: null,
    });

    await expect(provisionStudentAccount(supabase, competitorId)).resolves.toEqual({ authUserId, handle });
    expect(listUsers.mock.calls.map(([args]) => args.page)).toEqual([1, 2]);
  });

  it("refuses a matching Auth account whose trusted account type is not student", async () => {
    const { fetchRequest, supabase } = makeDatabase();
    fetchRequest.mockResolvedValueOnce(Response.json([{ auth_user_id: null }]));
    createUser.mockResolvedValue({
      data: { user: null },
      error: { message: "A user with this email address has already been registered" },
    });
    listUsers.mockResolvedValue({
      data: {
        users: [{ id: authUserId, email, app_metadata: {}, user_metadata: { account_type: "student" } }],
        nextPage: null,
      },
      error: null,
    });

    await expect(provisionStudentAccount(supabase, competitorId)).rejects.toBeInstanceOf(StudentAccountConflictError);
    expect(fetchRequest).toHaveBeenCalledTimes(1);
  });

  it("accepts the same linked Auth user if another call wins the conditional update", async () => {
    const { fetchRequest, supabase } = makeDatabase();
    fetchRequest
      .mockResolvedValueOnce(Response.json([{ auth_user_id: null }]))
      .mockResolvedValueOnce(noRows())
      .mockResolvedValueOnce(Response.json([{ auth_user_id: authUserId }]));
    createUser.mockResolvedValue({ data: { user: { id: authUserId } }, error: null });

    await expect(provisionStudentAccount(supabase, competitorId)).resolves.toEqual({ authUserId, handle });
  });

  it("does not replace an Auth user linked by a concurrent update", async () => {
    const { fetchRequest, supabase } = makeDatabase();
    fetchRequest
      .mockResolvedValueOnce(Response.json([{ auth_user_id: null }]))
      .mockResolvedValueOnce(noRows())
      .mockResolvedValueOnce(Response.json([{ auth_user_id: "00000000-0000-4000-8000-000000000013" }]));
    createUser.mockResolvedValue({ data: { user: { id: authUserId } }, error: null });

    await expect(provisionStudentAccount(supabase, competitorId)).rejects.toBeInstanceOf(StudentAccountConflictError);
  });
});

describe("issueActivationToken", () => {
  it("stores a hash with a seven-day expiry and returns a 43-character token", async () => {
    const { fetchRequest, supabase } = makeDatabase();
    fetchRequest
      .mockResolvedValueOnce(Response.json([{ auth_user_id: authUserId }]))
      .mockResolvedValueOnce(new Response(null, { status: 201 }));
    const before = Date.now();

    const { token, expiresAt } = await issueActivationToken(supabase, competitorId);

    const after = Date.now();
    expect(token).toMatch(/^[a-zA-Z0-9_-]{43}$/);
    expect(Buffer.from(token, "base64url")).toHaveLength(32);
    const [request, init] = fetchRequest.mock.calls[1];
    const body = JSON.parse(String(init?.body));
    expect(new URL(String(request)).pathname).toBe("/rest/v1/student_activations");
    expect(init?.method).toBe("POST");
    expect(body).toEqual({
      competitor_id: competitorId,
      token_hash: createHash("sha256").update(token).digest("hex"),
      expires_at: expiresAt,
    });
    const issuedAt = Date.parse(body.expires_at) - 7 * 24 * 60 * 60 * 1000;
    expect(issuedAt).toBeGreaterThanOrEqual(before);
    expect(issuedAt).toBeLessThanOrEqual(after);
  });

  it("distinguishes an activation insert denial without exposing database detail", async () => {
    const { fetchRequest, supabase } = makeDatabase();
    fetchRequest.mockResolvedValueOnce(Response.json([{ auth_user_id: authUserId }]))
      .mockResolvedValueOnce(Response.json({
        code: "42501", message: "fixture-token fixture@example.invalid",
      }, { status: 403 }));

    await expect(issueActivationToken(supabase, competitorId)).rejects.toBeInstanceOf(StudentActivationDeniedError);
  });

  it("cannot issue a token before the student Auth link exists", async () => {
    const { fetchRequest, supabase } = makeDatabase();
    fetchRequest.mockResolvedValueOnce(Response.json([{ auth_user_id: null }]));

    await expect(issueActivationToken(supabase, competitorId)).rejects.toThrow("Student account is unavailable");
    expect(fetchRequest).toHaveBeenCalledTimes(1);
  });
});

describe("redeemActivationToken", () => {
  it("only redeems a matching, unused and unexpired hash in one update", async () => {
    const { fetchRequest, supabase } = makeDatabase();
    fetchRequest.mockResolvedValueOnce(Response.json([{ competitor_id: competitorId, competitors: { auth_user_id: authUserId } }]));

    await expect(redeemActivationToken(supabase, rawToken)).resolves.toEqual({ competitorId, authUserId });
    expect(fetchRequest).toHaveBeenCalledTimes(1);
    const [request, init] = fetchRequest.mock.calls[0];
    const query = new URL(String(request)).searchParams;
    expect(query.get("token_hash")).toBe(`eq.${tokenHash}`);
    expect(query.get("used_at")).toBe("is.null");
    expect(query.get("expires_at")).toBe("gt.now");
    expect(init).toMatchObject({ method: "PATCH", body: JSON.stringify({ used_at: "now" }) });
  });

  it.each(["expired", "used", "unknown"])("returns null for a token that is %s", async () => {
    const { fetchRequest, supabase } = makeDatabase();
    fetchRequest.mockResolvedValueOnce(noRows());
    await expect(redeemActivationToken(supabase, rawToken)).resolves.toBeNull();
  });

  it("returns null for a malformed token without a database request", async () => {
    const { fetchRequest, supabase } = makeDatabase();
    await expect(redeemActivationToken(supabase, "invalid")).resolves.toBeNull();
    expect(fetchRequest).not.toHaveBeenCalled();
  });

  it("has only one success when two requests redeem the same token concurrently", async () => {
    const { fetchRequest, supabase } = makeDatabase();
    let unused = true;
    fetchRequest.mockImplementation(async () => {
      await Promise.resolve();
      if (!unused) return noRows();
      unused = false;
      return Response.json([{ competitor_id: competitorId, competitors: { auth_user_id: authUserId } }]);
    });

    const results = await Promise.all([
      redeemActivationToken(supabase, rawToken),
      redeemActivationToken(supabase, rawToken),
    ]);
    expect(results).toHaveLength(2);
    expect(results.filter(Boolean)).toEqual([{ competitorId, authUserId }]);
    expect(results).toContain(null);
    expect(fetchRequest).toHaveBeenCalledTimes(2);
  });
});
