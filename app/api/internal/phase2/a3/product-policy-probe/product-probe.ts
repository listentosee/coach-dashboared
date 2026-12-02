import { createClient, type RealtimeChannel, type SupabaseClient } from '@supabase/supabase-js'

const bucket = 'phase2-a3-scratch'
const original = 'a3 fixture original\n'
const replacement = 'a3 fixture replacement\n'
const probeEvent = 'a3-probe'
const postgresSteps = ['first', 'foreign', 'last'] as const
const groups = ['app', 'admin', 'human'] as const
const runLabelPattern = /^[a-z0-9][a-z0-9-]{0,24}$/

type Group = typeof groups[number]
type Clients = { app: SupabaseClient; admin: SupabaseClient; human?: SupabaseClient }
type Storage = ReturnType<SupabaseClient['storage']['from']>
type Step = typeof postgresSteps[number]

export function createBoundProductClient(origin: string, publishableKey: string, accessToken?: () => Promise<string>) {
  return createClient(origin, publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    accessToken,
    global: {
      fetch: (input, init) => fetch(input, { ...init, redirect: 'error', signal: AbortSignal.timeout(5_000) }),
    },
  })
}

function storageAccessError(error: unknown) {
  if (typeof error !== 'object' || error === null || !('status' in error)) return false
  return ['401', '403', '404'].includes(String(error.status))
}

async function downloadMatches(store: Storage, path: string, bytes: string) {
  const { data, error } = await store.download(path)
  return !error && data?.size === bytes.length && await data.text() === bytes
}

async function listContains(store: Storage, prefix: Group, name: string) {
  const { data, error } = await store.list(prefix, { search: name, limit: 10 })
  return !error && data?.some((file) => file.name === name)
}

async function signedBytesMatch(store: Storage, path: string, origin: string) {
  const { data, error } = await store.createSignedUrl(path, 60)
  if (error || !data) return false
  const signed = new URL(data.signedUrl)
  if (signed.origin !== origin || signed.pathname !== '/storage/v1/object/sign/' + bucket + '/' + path) return false
  const response = await fetch(signed, { redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(5_000) })
  return response.ok && await response.text() === replacement
}

type NamedStore = { group: Group; store: Storage; path: string }

async function deniedOperations(actor: Storage, foreign: NamedStore, run: string) {
  const { group, path, store } = foreign
  const attemptedName = 'denied-' + run + '.txt'
  const upload = await actor.upload(group + '/' + attemptedName, original, { contentType: 'text/plain' })
  const update = await actor.update(path, original, { contentType: 'text/plain' })
  const download = await actor.download(path)
  const sign = await actor.createSignedUrl(path, 60)
  const list = await actor.list(group, { limit: 10 })
  const remove = await actor.remove([path])
  const attempted = await store.download(group + '/' + attemptedName)
  return {
    uploadDenied: storageAccessError(upload.error),
    updateDenied: storageAccessError(update.error),
    downloadDenied: storageAccessError(download.error),
    signDenied: storageAccessError(sign.error),
    listingHidden: storageAccessError(list.error) || (!list.error && list.data.length === 0),
    deleteDenied: storageAccessError(remove.error) || (!remove.error && remove.data.length === 0),
    foreignUnchanged: await downloadMatches(store, path, replacement),
    attemptedObjectAbsent: storageAccessError(attempted.error) && !await listContains(store, group, attemptedName),
  }
}

export async function runStorageProbe(clients: Clients, anonymous: SupabaseClient, origin: string, run: string) {
  if (!runLabelPattern.test(run)) throw new Error('Invalid A3 fixture label')
  const name = 'check-' + run + '.txt'
  const stores = groups.flatMap((group) => clients[group]
    ? [{ group, store: clients[group].storage.from(bucket), path: group + '/' + name }]
    : [])
  const allows = await Promise.all(stores.map(async ({ group, store, path }) => {
    const upload = await store.upload(path, original, { contentType: 'text/plain' })
    const originalBytesMatch = await downloadMatches(store, path, original)
    const replacementUpload = await store.upload(path, replacement, { contentType: 'text/plain', upsert: true })
    return {
      upload: !upload.error,
      originalBytesMatch,
      upsert: !replacementUpload.error,
      replacementBytesMatch: await downloadMatches(store, path, replacement),
      list: Boolean(await listContains(store, group, name)),
      signedBytesMatch: await signedBytesMatch(store, path, origin),
    }
  }))
  // Run denials serially so attempts at one foreign key cannot hide one another.
  const denials = []
  for (const [index, actor] of stores.entries()) {
    denials.push(await deniedOperations(actor.store, stores[(index + 1) % stores.length], run))
  }
  denials.push(await deniedOperations(anonymous.storage.from(bucket), stores[0], run))
  const removals = await Promise.all(stores.map(async ({ group, store, path }) => {
    const remove = await store.remove([path])
    const download = await store.download(path)
    return !remove.error && remove.data.length === 1 && storageAccessError(download.error)
      && !await listContains(store, group, name)
  }))
  const allTrue = (checks: Record<string, boolean>) => Object.values(checks).every(Boolean)
  return {
    ok: stores.length === 3 && allows.every(allTrue) && denials.every(allTrue) && removals.every(Boolean),
    humanIncluded: stores.length === 3,
    allows,
    denials,
    removals,
  }
}

function subscribe(channel: RealtimeChannel, deadline: number) {
  return new Promise<{ joined: boolean; authorizationDenied: boolean }>((resolve) => {
    const timer = setTimeout(() => resolve({ joined: false, authorizationDenied: false }), deadline)
    channel.subscribe((status, error) => {
      if (status === 'SUBSCRIBED') {
        clearTimeout(timer)
        resolve({ joined: true, authorizationDenied: false })
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
        clearTimeout(timer)
        resolve({ joined: false, authorizationDenied: /unauthori[sz]ed|unauthenticated|permission|forbidden|invalid (?:jwt|token)|jwt required/i.test(error?.message ?? '') })
      }
    }, deadline)
  })
}

function watchPostgres(client: SupabaseClient, group: Group, run: string) {
  const received = new Set<Step>()
  let foreign = false
  let finishReadiness: (value: boolean) => void = () => {}
  const readiness = new Promise<boolean>((resolve) => { finishReadiness = resolve })
  const channel = client.channel('a3-changes-' + group + '-' + run)
    .on<{ run_label: string; step: Step; cohort: string }>('postgres_changes', {
      event: 'INSERT', schema: 'phase2_a3', table: 'change_events', filter: 'run_label=eq.' + run,
    }, ({ new: row }) => {
      if (row.run_label !== run || !postgresSteps.includes(row.step)) return
      if (row.cohort === group) received.add(row.step)
      else foreign = true
    })
    .on('system', {}, (message) => {
      if (message?.extension === 'postgres_changes' && message.status === 'ok'
        && message.message === 'Subscribed to PostgreSQL') finishReadiness(true)
    })
  const timer = setTimeout(() => finishReadiness(false), 6_000)
  const ready = Promise.all([subscribe(channel, 6_000), readiness]).then(([join, system]) => {
    clearTimeout(timer)
    return join.joined && system
  })
  return {
    ready,
    checks: () => ({
      first: received.has('first'), repeated: received.has('foreign') && received.has('last'), foreignHidden: !foreign,
    }),
    close: () => client.removeChannel(channel),
  }
}

export async function runPostgresChangesProbe(
  clients: Clients,
  run: string,
  readyToEmit: () => void,
  windowMs = 20_000,
) {
  if (!runLabelPattern.test(run)) throw new Error('Invalid A3 fixture label')
  const watchers = groups.flatMap((group) => clients[group] ? [watchPostgres(clients[group], group, run)] : [])
  try {
    const ready = (await Promise.all(watchers.map((watcher) => watcher.ready))).every(Boolean)
    if (ready) {
      readyToEmit()
      await new Promise((resolve) => setTimeout(resolve, windowMs))
    }
    const observations = watchers.map((watcher) => watcher.checks())
    return {
      ok: ready && watchers.length === 3 && observations.every((observation) => Object.values(observation).every(Boolean)),
      ready,
      humanIncluded: watchers.length === 3,
      observations,
    }
  } finally {
    await Promise.all(watchers.map((watcher) => watcher.close()))
  }
}

function receiveMarkers(client: SupabaseClient, topic: string, run: string, self = false) {
  const received = new Set<string>()
  const channel = client.channel(topic, { config: { private: true, broadcast: { ack: true, self } } })
    .on<{ run: string; marker: string }>('broadcast', { event: probeEvent }, (message) => {
      if (message.payload?.run === run) received.add(message.payload.marker)
    })
  return { channel, received }
}

async function waitForMarker(received: Set<string>, marker: string, timeout: number) {
  const deadline = Date.now() + timeout
  while (!received.has(marker) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  return received.has(marker)
}

export async function runPrivateBroadcastProbe(
  subscriber: SupabaseClient,
  publisher: SupabaseClient,
  unrefreshed: SupabaseClient,
  wrongRole: SupabaseClient,
  anonymous: SupabaseClient,
  refresh: (kind: 'own' | 'foreign') => Promise<void>,
  run: string,
  originalExpiresAt: number,
) {
  if (!runLabelPattern.test(run)) throw new Error('Invalid A3 fixture label')
  const initialLifetime = originalExpiresAt - Date.now()
  if (!Number.isSafeInteger(initialLifetime) || initialLifetime < 10_000 || initialLifetime > 45_000) {
    throw new Error('A3 needs a verified short-lived Broadcast token')
  }
  const topic = 'phase2-a3:app'
  const observer = receiveMarkers(subscriber, topic, run)
  const sender = receiveMarkers(publisher, topic, run, true)
  const expired = receiveMarkers(unrefreshed, topic, run)
  const wrong = receiveMarkers(wrongRole, topic, run)
  const publicClient = receiveMarkers(anonymous, topic, run)
  const send = (marker: string) => sender.channel.send({ type: 'broadcast', event: probeEvent, payload: { run, marker } })
  try {
    const [subscribed, publishing, expiryControl, excluded, anonymousJoin] = await Promise.all([
      subscribe(observer.channel, 5_000),
      subscribe(sender.channel, 5_000),
      subscribe(expired.channel, 5_000),
      subscribe(wrong.channel, 5_000),
      subscribe(publicClient.channel, 5_000),
    ])
    const admitted = subscribed.joined && publishing.joined && expiryControl.joined
    if (!admitted) return { ok: false, admitted }
    const firstSent = await send('before') === 'ok'
    const [initialObserver, initialExpiryControl] = await Promise.all([
      waitForMarker(observer.received, 'before', 2_000), waitForMarker(expired.received, 'before', 2_000),
    ])
    const first = firstSent && initialObserver && initialExpiryControl
    await refresh('own')
    const refreshedBeforeExpiry = Date.now() < originalExpiresAt
    // The old token's expiry distinguishes a healthy refreshed connection from
    // one still using its original JWT. Allow time for provider expiry checks.
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, originalExpiresAt - Date.now()) + 1_000))
    const refreshed = refreshedBeforeExpiry && await send('refreshed') === 'ok'
      && await waitForMarker(observer.received, 'refreshed', 2_000)
    const originalTokenExpired = !await waitForMarker(expired.received, 'refreshed', 2_000)
    await refresh('foreign')
    await new Promise((resolve) => setTimeout(resolve, 750))
    const control = await send('after-denied-refresh') === 'ok'
      && await waitForMarker(sender.received, 'after-denied-refresh', 2_000)
    const lostAccess = !await waitForMarker(observer.received, 'after-denied-refresh', 2_000)
    const wrongRoleDenied = excluded.authorizationDenied && wrong.received.size === 0
    const anonymousDenied = anonymousJoin.authorizationDenied && publicClient.received.size === 0
    return {
      ok: admitted && first && refreshed && originalTokenExpired && control && lostAccess && wrongRoleDenied && anonymousDenied,
      admitted, first, refreshed, originalTokenExpired, control, lostAccess, wrongRoleDenied, anonymousDenied,
    }
  } finally {
    await Promise.all([
      subscriber.removeChannel(observer.channel), publisher.removeChannel(sender.channel),
      unrefreshed.removeChannel(expired.channel), wrongRole.removeChannel(wrong.channel),
      anonymous.removeChannel(publicClient.channel),
    ])
  }
}
