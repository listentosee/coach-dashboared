// lib/config/index.ts
// PAT-CFG-01: Typed configuration for Supabase env values.
// All env values are read ONCE here and exported as a typed object.
// IMPORTANT: NEXT_PUBLIC_* vars must be accessed as literal process.env.NEXT_PUBLIC_X
// expressions — Next.js does static replacement at build time and cannot resolve
// dynamic access like process.env[key].

export const config = {
  supabase: {
    url: process.env.NEXT_PUBLIC_DB_SUPABASE_URL ?? '',
    anonKey: process.env.NEXT_PUBLIC_DB_SUPABASE_ANON_KEY ?? '',
  },
} as const

export type AppConfig = typeof config
