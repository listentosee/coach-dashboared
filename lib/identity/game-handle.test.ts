import { describe, expect, it, vi } from "vitest";
import type { AnySupabaseClient } from "../integrations/game-platform/repository";
import { ensureGameHandle, GAME_HANDLE_PATTERN, gameHandleEmail, generateGameHandle } from "./game-handle";

const owner = { kind: "competitor", id: "00000000-0000-4000-8000-000000000001" } as const;
const savedHandle = "cg-ab2cd3";
const uniqueViolation = { data: null, error: { code: "23505" } };

function mockClient() {
  const ownerResult = vi.fn().mockResolvedValue({ data: { game_handle: null }, error: null });
  const registryResult = vi.fn().mockResolvedValue({ data: null, error: null });
  const insert = vi.fn().mockResolvedValue({ error: null });
  const updateResult = vi.fn().mockResolvedValue({ data: null, error: null });
  const ownerFilter = vi.fn(() => ({ maybeSingle: ownerResult }));
  const registryOwnerFilter = vi.fn(() => ({ maybeSingle: registryResult }));
  const registryKindFilter = vi.fn(() => ({ eq: registryOwnerFilter }));
  const updateSelect = vi.fn(() => ({ maybeSingle: updateResult }));
  const updateNullFilter = vi.fn(() => ({ select: updateSelect }));
  const updateOwnerFilter = vi.fn(() => ({ is: updateNullFilter }));
  const update = vi.fn((values: { game_handle: string }) => {
    updateResult.mockResolvedValueOnce({ data: values, error: null });
    return { eq: updateOwnerFilter };
  });
  const from = vi.fn((table: string) => {
    if (table === "game_handles") return { insert, select: vi.fn(() => ({ eq: registryKindFilter })) };
    return { select: vi.fn(() => ({ eq: ownerFilter })), update };
  });
  return {
    supabase: { from } as unknown as AnySupabaseClient,
    from, ownerResult, registryResult, insert, update, updateNullFilter, updateResult,
    ownerFilter, registryKindFilter, registryOwnerFilter, updateOwnerFilter,
  };
}

describe("game handle format", () => {
  it("generates handles from the approved alphabet", () => {
    for (let i = 0; i < 1_000; i++) {
      const handle = generateGameHandle();
      expect(handle).toMatch(/^cg-[abcdefghjkmnpqrstuvwxyz23456789]{6}$/);
      expect(GAME_HANDLE_PATTERN.test(handle)).toBe(true);
    }
    expect(GAME_HANDLE_PATTERN.test("cg-ab1cd0")).toBe(false);
  });

  it("uses the game identity domain", () => {
    expect(gameHandleEmail(savedHandle)).toBe("cg-ab2cd3@cyber-guild.org");
  });
});

describe("ensureGameHandle", () => {
  it("returns the owner's existing handle without reserving or writing", async () => {
    const db = mockClient();
    db.ownerResult.mockResolvedValueOnce({ data: { game_handle: savedHandle }, error: null });

    await expect(ensureGameHandle(db.supabase, owner)).resolves.toBe(savedHandle);
    expect(db.insert).not.toHaveBeenCalled();
    expect(db.update).not.toHaveBeenCalled();
  });

  it("reserves and assigns a handle to the requested coach profile", async () => {
    const db = mockClient();
    const coach = { ...owner, kind: "coach" } as const;

    const handle = await ensureGameHandle(db.supabase, coach);
    expect(handle).toMatch(GAME_HANDLE_PATTERN);
    expect(db.insert).toHaveBeenCalledWith({ handle, owner_kind: "coach", owner_id: coach.id });
    expect(db.from).toHaveBeenCalledWith("profiles");
    expect(db.ownerFilter).toHaveBeenCalledWith("id", coach.id);
    expect(db.update).toHaveBeenCalledWith({ game_handle: handle });
    expect(db.updateOwnerFilter).toHaveBeenCalledWith("id", coach.id);
    expect(db.updateNullFilter).toHaveBeenCalledWith("game_handle", null);
  });

  it("retries when a generated handle is already reserved by someone else", async () => {
    const db = mockClient();
    db.insert.mockResolvedValueOnce(uniqueViolation);

    await expect(ensureGameHandle(db.supabase, owner)).resolves.toMatch(GAME_HANDLE_PATTERN);
    expect(db.from).toHaveBeenCalledWith("competitors");
    expect(db.insert).toHaveBeenCalledTimes(2);
    expect(db.update).toHaveBeenCalledTimes(1);
  });

  it("stops after five unique collisions", async () => {
    const db = mockClient();
    db.insert.mockResolvedValue(uniqueViolation);

    await expect(ensureGameHandle(db.supabase, owner)).rejects.toThrow("Could not reserve game handle");
    expect(db.insert).toHaveBeenCalledTimes(5);
    expect(db.update).not.toHaveBeenCalled();
  });

  it("reuses a reservation made by an earlier or concurrent call for the same owner", async () => {
    const db = mockClient();
    db.insert.mockResolvedValueOnce(uniqueViolation);
    db.registryResult.mockResolvedValueOnce({ data: { handle: savedHandle }, error: null });

    await expect(ensureGameHandle(db.supabase, owner)).resolves.toBe(savedHandle);
    expect(db.insert).toHaveBeenCalledTimes(1);
    expect(db.registryKindFilter).toHaveBeenCalledWith("owner_kind", owner.kind);
    expect(db.registryOwnerFilter).toHaveBeenCalledWith("owner_id", owner.id);
    expect(db.update).toHaveBeenCalledWith({ game_handle: savedHandle });
  });

  it("returns the assigned handle when a concurrent write already set it", async () => {
    const db = mockClient();
    db.insert.mockResolvedValueOnce(uniqueViolation);
    db.registryResult.mockResolvedValueOnce({ data: { handle: savedHandle }, error: null });
    db.updateResult.mockResolvedValueOnce({ data: null, error: null });
    db.ownerResult
      .mockResolvedValueOnce({ data: { game_handle: null }, error: null })
      .mockResolvedValueOnce({ data: { game_handle: savedHandle }, error: null });

    await expect(ensureGameHandle(db.supabase, owner)).resolves.toBe(savedHandle);
    expect(db.ownerResult).toHaveBeenCalledTimes(2);
    expect(db.update).toHaveBeenCalledTimes(1);
  });

  it("cannot succeed when the owner is missing or becomes unavailable", async () => {
    const db = mockClient();
    db.ownerResult.mockResolvedValueOnce({ data: null, error: null });
    await expect(ensureGameHandle(db.supabase, owner)).rejects.toThrow("Could not read game handle owner");
    expect(db.insert).not.toHaveBeenCalled();

    db.updateResult.mockResolvedValueOnce({ data: null, error: null });
    db.ownerResult
      .mockResolvedValueOnce({ data: { game_handle: null }, error: null })
      .mockResolvedValueOnce({ data: null, error: null });
    await expect(ensureGameHandle(db.supabase, owner)).rejects.toThrow("Could not read game handle owner");
  });

  it("fails immediately when the registry write returns another database error", async () => {
    const db = mockClient();
    db.insert.mockResolvedValueOnce({ error: { code: "42501" } });

    await expect(ensureGameHandle(db.supabase, owner)).rejects.toThrow("Could not reserve game handle");
    expect(db.insert).toHaveBeenCalledTimes(1);
    expect(db.update).not.toHaveBeenCalled();
  });
});
