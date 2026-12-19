import { afterEach, describe, expect, it } from 'vitest'
import { createClient, type RealtimeChannel, type SupabaseClient } from '@supabase/supabase-js'

// realtime-js returns the existing channel when `channel(topic)` names a topic
// it still holds (supabase/supabase-js#2896). Our effects remove a channel and
// subscribe to the same topic in one React commit (`coach-all-messages` does it
// on every refresh), so removal must drop the old channel at once. This pins
// that behavior against the installed realtime-js and Phoenix client.

class JoinAckSocket {
  static CONNECTING = 0
  static OPEN = 1
  static CLOSING = 2
  static CLOSED = 3
  static instances: JoinAckSocket[] = []

  readyState = JoinAckSocket.CONNECTING
  binaryType = 'arraybuffer'
  sent: string[] = []
  onopen: ((event: unknown) => void) | null = null
  onclose: ((event: unknown) => void) | null = null
  onerror: ((event: unknown) => void) | null = null
  onmessage: ((event: { data: string }) => void) | null = null

  constructor(public url: string) {
    JoinAckSocket.instances.push(this)
    queueMicrotask(() => {
      this.readyState = JoinAckSocket.OPEN
      this.onopen?.({})
    })
  }

  // Acknowledges joins and never answers a leave, like a server mid round trip.
  send(data: string) {
    this.sent.push(String(data))
    const message = JSON.parse(String(data)) as unknown
    if (Array.isArray(message) && message[3] === 'phx_join') {
      const [joinRef, ref, topic] = message
      queueMicrotask(() => this.onmessage?.({
        data: JSON.stringify([joinRef, ref, topic, 'phx_reply', { status: 'ok', response: {} }]),
      }))
    }
  }

  close() {
    this.readyState = JoinAckSocket.CLOSED
    this.onclose?.({ code: 1000 })
  }
}

const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms))
const listen = (channel: RealtimeChannel) =>
  channel.on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages' }, () => {})

let supabase: SupabaseClient | undefined

afterEach(() => {
  supabase?.realtime.disconnect()
  supabase = undefined
  JoinAckSocket.instances = []
})

describe('Realtime resubscribe to the same topic', () => {
  it('builds a fresh channel when the old one is removed in the same tick', async () => {
    supabase = createClient('https://db.example.invalid', 'synthetic-unit-test-key', {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      realtime: { transport: JoinAckSocket as never, timeout: 50 },
    })
    const statuses: string[] = []

    const first = listen(supabase.channel('coach-all-messages')).subscribe((status) => statuses.push(`first:${status}`))
    await tick(5)
    expect(statuses).toEqual(['first:SUBSCRIBED'])

    void supabase.removeChannel(first)
    const second = listen(supabase.channel('coach-all-messages')).subscribe((status) => statuses.push(`second:${status}`))
    await tick(5)

    expect(second).not.toBe(first)
    expect(statuses).toEqual(['first:SUBSCRIBED', 'first:CLOSED', 'second:SUBSCRIBED'])

    // Past the leave timeout, the replacement is still the only channel held.
    await tick(150)
    expect(supabase.getChannels()).toEqual([second])
  })
})
