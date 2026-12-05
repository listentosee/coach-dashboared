import { randomInt } from "node:crypto";
import type { AnySupabaseClient } from "../integrations/game-platform/repository";

export const GAME_HANDLE_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";
export const GAME_HANDLE_PATTERN = new RegExp(`^cg-[${GAME_HANDLE_ALPHABET}]{6}$`);
export const GAME_HANDLE_DOMAIN = "cyber-guild.org";

type GameHandleOwner = { kind: "competitor" | "coach"; id: string };

export function generateGameHandle(): string {
  const suffix = Array.from({ length: 6 }, () => GAME_HANDLE_ALPHABET[randomInt(GAME_HANDLE_ALPHABET.length)]);
  return `cg-${suffix.join("")}`;
}

export function gameHandleEmail(handle: string): string {
  return `${handle}@${GAME_HANDLE_DOMAIN}`;
}

async function reserveGameHandle(supabase: AnySupabaseClient, owner: GameHandleOwner): Promise<string> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const handle = generateGameHandle();
    const { error } = await supabase
      .from("game_handles")
      .insert({ handle, owner_kind: owner.kind, owner_id: owner.id });
    if (!error) return handle;
    if (error.code !== "23505") break;

    // An owner uniqueness conflict can outlive a failed assignment or come from another call.
    const reserved = await supabase
      .from("game_handles")
      .select("handle")
      .eq("owner_kind", owner.kind)
      .eq("owner_id", owner.id)
      .maybeSingle();
    if (reserved.error) break;
    if (reserved.data) return reserved.data.handle;
  }
  throw new Error("Could not reserve game handle");
}

export async function ensureGameHandle(
  supabase: AnySupabaseClient,
  owner: GameHandleOwner,
): Promise<string> {
  const table = owner.kind === "competitor" ? "competitors" : "profiles";
  const readOwnerHandle = async (): Promise<string | null> => {
    const { data, error } = await supabase
      .from(table)
      .select("game_handle")
      .eq("id", owner.id)
      .maybeSingle();
    if (error || !data) throw new Error("Could not read game handle owner");
    return data.game_handle;
  };

  const existing = await readOwnerHandle();
  if (existing !== null) return existing;

  const handle = await reserveGameHandle(supabase, owner);
  const assigned = await supabase
    .from(table)
    .update({ game_handle: handle })
    .eq("id", owner.id)
    .is("game_handle", null)
    .select("game_handle")
    .maybeSingle();
  if (assigned.error) throw new Error("Could not assign game handle");

  const saved = assigned.data ? assigned.data.game_handle : await readOwnerHandle();
  if (saved !== handle) throw new Error("Could not assign game handle");
  return handle;
}
