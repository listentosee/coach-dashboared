import type { SupabaseClient } from '@supabase/supabase-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { runPostgresChangesProbe, runPrivateBroadcastProbe, runStorageProbe } from './product-probe'

const origin = 'https://a3-fixture.invalid'
const run = 'a3-test'

type Group = 'app' | 'admin' | 'human'
type Routing = { corruptDeniedUpdate?: boolean; signedOrigin?: string }

function stores({ corruptDeniedUpdate, signedOrigin = origin }: Routing = {}) {
  const files = new Map<string, string>()
  vi.stubGlobal('fetch', vi.fn(async (value: URL) => {
    const key = value.pathname.split('/').slice(-2).join('/')
    return new Response(files.get(key))
  }))
  const deny = () => ({ data: null, error: { status: 403 } })
  const createActor = (group?: Group) => {
    const owns = (path: string) => Boolean(group && path.startsWith(group + '/'))
    const storage = {
      upload: (path: string, body: string) => {
        if (!owns(path)) return deny()
        files.set(path, body)
        return { error: null }
      },
      update: (path: string, body: string) => {
        if (corruptDeniedUpdate) files.set(path, body)
        return deny()
      },
      download: (path: string) => owns(path) && files.has(path)
        ? { data: new Blob([files.get(path)!]), error: null }
        : deny(),
      list: (prefix: string) => ({
        data: group === prefix ? [...files.keys()].filter(owns).map((path) => ({ name: path.split('/')[1] })) : [],
        error: null,
      }),
      createSignedUrl: (path: string) => owns(path)
        ? { data: { signedUrl: signedOrigin + '/storage/v1/object/sign/phase2-a3-scratch/' + path + '?token=fake' }, error: null }
        : deny(),
      remove: ([path]: string[]) => ({ data: owns(path) && files.delete(path) ? [{}] : [], error: null }),
    }
    return { storage: { from: () => storage } } as unknown as SupabaseClient
  }
  return { files, clients: { app: createActor('app'), admin: createActor('admin'), human: createActor('human') }, anonymous: createActor() }
}

type Payload = { new?: { run_label: string; step: string; cohort: string }; payload?: { run: string; marker: string } }
type Handler = (payload: Payload | Record<string, string>) => void

function fakeChannels() {
  const wires: { ready: boolean; joined: boolean; listeners: Map<string, Handler>; close: ReturnType<typeof vi.fn> }[] = []
  function client({ healthy = true, joined = true, publicLabel = '' } = {}) {
    const wire = { ready: healthy, joined, listeners: new Map<string, Handler>(), close: vi.fn() }
    const builder = {
      on(type: string, _filter: unknown, callback: Handler) {
        wire.listeners.set(type, callback)
        return builder
      },
      subscribe(callback: (status: string, error?: Error) => void) {
        if (joined) callback('SUBSCRIBED')
        else callback('CHANNEL_ERROR', new Error('permission denied'))
        if (healthy) wire.listeners.get('system')?.({
          extension: 'postgres_changes', status: 'ok', message: 'Subscribed to PostgreSQL',
        })
        return builder
      },
      send({ payload }: { payload: { run: string; marker: string } }) {
        for (const receiver of wires) {
          if (receiver.joined) receiver.listeners.get('broadcast')?.({ payload })
        }
        return Promise.resolve('ok')
      },
      publicLabel,
    }
    wires.push(wire)
    return { channel: () => builder, removeChannel: wire.close } as unknown as SupabaseClient
  }
  return { client, wires }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('A3 product evidence', () => {
  it('checks scoped Storage reads, signed bytes and persisted denials, then removes successful objects', async () => {
    const world = stores()
    const evidence = await runStorageProbe(world.clients, world.anonymous, origin, run)
    expect(evidence.ok).toBe(true)
    expect(world.files.size).toBe(0)
    expect(fetch).toHaveBeenCalledTimes(3)
  })

  it('refuses a misdirected signed URL and detects a denied response that modified stored bytes', async () => {
    const world = stores({ corruptDeniedUpdate: true, signedOrigin: 'https://wrong.invalid' })
    const evidence = await runStorageProbe(world.clients, world.anonymous, origin, run)
    expect(evidence.ok).toBe(false)
    expect(evidence.allows.every(({ signedBytesMatch }) => !signedBytesMatch)).toBe(true)
    expect(evidence.denials.every(({ foreignUnchanged }) => !foreignUnchanged)).toBe(true)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('requires Postgres system readiness before accepting event absence', async () => {
    vi.useFakeTimers()
    const world = fakeChannels()
    const readyToEmit = vi.fn()
    const evidence = runPostgresChangesProbe({
      app: world.client(), admin: world.client({ healthy: false }), human: world.client(),
    }, run, readyToEmit, 10)
    await vi.runAllTimersAsync()
    expect(await evidence).toMatchObject({ ok: false, ready: false })
    expect(readyToEmit).not.toHaveBeenCalled()
    expect(world.wires.every(({ close }) => close.mock.calls.length === 1)).toBe(true)
  })

  it('requires repeated known-good events and reports any foreign row', async () => {
    vi.useFakeTimers()
    const world = fakeChannels()
    const clients = { app: world.client(), admin: world.client(), human: world.client() }
    const evidence = runPostgresChangesProbe(clients, run, () => {
      for (const [index, cohort] of ['app', 'admin', 'human'].entries()) {
        const receive = world.wires[index].listeners.get('postgres_changes')
        for (const step of ['first', 'foreign', 'last']) {
          receive?.({ new: { run_label: run, step, cohort } })
        }
      }
      world.wires[0].listeners.get('postgres_changes')?.({ new: { run_label: run, step: 'foreign', cohort: 'human' } })
    }, 10)
    await vi.runAllTimersAsync()
    expect(await evidence).toMatchObject({
      ok: false, ready: true,
      observations: [
        { first: true, repeated: true, foreignHidden: false },
        { first: true, repeated: true, foreignHidden: true },
        { first: true, repeated: true, foreignHidden: true },
      ],
    })
  })

  it('exercises private join, verifies refresh beyond the original token lifetime and loses foreign scope', async () => {
    vi.useFakeTimers()
    const world = fakeChannels()
    const clients = [
      world.client(), world.client(), world.client(), world.client({ joined: false }), world.client({ joined: false }),
    ] as const
    const expires = Date.now() + 12_000
    setTimeout(() => { world.wires[2].joined = false }, 12_000)
    const refresh = vi.fn(async (kind: 'own' | 'foreign') => {
      if (kind === 'own') expect(Date.now()).toBeLessThan(expires)
      else {
        expect(Date.now()).toBeGreaterThan(expires)
        world.wires[0].joined = false
      }
    })
    const evidence = runPrivateBroadcastProbe(...clients, refresh, run, expires)
    await vi.runAllTimersAsync()
    expect(await evidence).toMatchObject({
      ok: true, admitted: true, first: true, refreshed: true, originalTokenExpired: true, control: true,
      lostAccess: true, wrongRoleDenied: true, anonymousDenied: true,
    })
  })
})
