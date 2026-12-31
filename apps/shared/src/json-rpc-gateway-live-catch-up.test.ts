import { describe, expect, it, vi } from 'vitest'

import type { GatewayEvent } from './gateway-events'
import { JsonRpcGatewayClient } from './json-rpc-gateway'

/** One chat's frames lost on a socket that stays open because other chats keep streaming. */
class FakeSocket extends EventTarget {
  static last: FakeSocket
  readyState = 0
  sent: Array<{ id: string; method: string; params: Record<string, unknown> }> = []

  constructor() {
    super()
    FakeSocket.last = this
  }

  send(data: string): void {
    this.sent.push(JSON.parse(data))
  }

  close(): void {
    this.readyState = 3
    this.dispatchEvent(new Event('close'))
  }

  frame(obj: object): void {
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ jsonrpc: '2.0', ...obj }) }))
  }

  event(sid: string, seq: number): void {
    this.frame({ method: 'event', params: frame(sid, seq) })
  }

  of(method: string) {
    return this.sent.filter(request => request.method === method)
  }
}

const frame = (sid: string, seq: number) => ({ type: 'message.delta', session_id: sid, seq, replay_epoch: `e-${sid}` })

const answer = (sid: string, seqs: number[], latest: number) => ({
  result: { events: seqs.map(seq => frame(sid, seq)), latest_seq: latest, replay_epoch: `e-${sid}` }
})

async function open(catchUpLiveGaps = true) {
  const client = new JsonRpcGatewayClient({
    catchUpLiveGaps,
    heartbeatDeadlineMs: 0,
    heartbeatIntervalMs: 0,
    socketFactory: () => new FakeSocket() as unknown as WebSocket
  })

  const connecting = client.connect('ws://x')
  const socket = FakeSocket.last

  socket.readyState = 1
  socket.dispatchEvent(new Event('open'))
  await connecting

  const seen: string[] = []

  client.onEvent((event: GatewayEvent) => {
    seen.push(event.type === 'session.replay_gap' ? `${event.session_id}:gap` : `${event.session_id}:${event.seq}`)
  })

  /** Answer the *n*th read of missed events once it was sent. */
  const answerRead = async (n: number, reply: object) => {
    await vi.waitFor(() => expect(socket.of('session.events.since')).toHaveLength(n))
    socket.frame({ id: socket.of('session.events.since')[n - 1]!.id, ...reply })
  }

  return { answerRead, client, seen, socket }
}

describe('missed frames on an open socket', () => {
  it('reads only the chat that skipped a frame and applies it in order while other chats stream', async () => {
    const { answerRead, seen, socket } = await open()

    socket.event('A', 1)
    socket.event('B', 1)
    socket.event('A', 3)
    socket.event('B', 2)

    expect(seen).toEqual(['A:1', 'B:1', 'B:2'])
    expect(socket.of('session.events.since').map(read => read.params)).toEqual([
      { last_seen: 1, replay_epoch: 'e-A', session_id: 'A' }
    ])

    await answerRead(1, answer('A', [2], 3))
    await vi.waitFor(() => expect(seen).toEqual(['A:1', 'B:1', 'B:2', 'A:2', 'A:3']))
  })

  it('recovers a lost last frame when asked, and changes nothing when none was missed', async () => {
    const { answerRead, client, seen, socket } = await open()

    socket.event('A', 1)

    const recovered = client.catchUpSession('A')
    await answerRead(1, answer('A', [2], 2))
    await recovered

    const quiet = client.catchUpSession('A')
    await answerRead(2, answer('A', [], 2))
    await quiet

    expect(seen).toEqual(['A:1', 'A:2'])
  })

  it('never skips a hole silently when it opens during a read or the owner does not answer', async () => {
    const stale = await open()

    stale.socket.event('A', 1)
    void stale.client.catchUpSession('A')
    stale.socket.event('A', 3)
    // Answered before A:2 and A:3 existed: ask again from the same cursor.
    await stale.answerRead(1, answer('A', [], 1))
    await stale.answerRead(2, answer('A', [2], 3))
    await vi.waitFor(() => expect(stale.seen).toEqual(['A:1', 'A:2', 'A:3']))

    const refused = await open()

    refused.socket.event('A', 1)
    refused.socket.event('A', 3)
    await refused.answerRead(1, { error: { code: 4001, message: 'unavailable' } })
    await refused.answerRead(2, { error: { code: 4001, message: 'unavailable' } })
    await vi.waitFor(() => expect(refused.seen).toEqual(['A:1', 'A:gap', 'A:3']))
  })

  it('does not replay events an attach snapshot already brought', async () => {
    const { client, seen, socket } = await open()

    const attach = async (n: number, last: number, meanwhile?: () => void) => {
      const attached = client.request('session.resume', { session_id: 'A' })

      meanwhile?.()
      socket.frame({
        id: socket.of('session.resume')[n - 1]!.id,
        result: { last_sequence: last, replay_epoch: 'e-A', session_id: 'A' }
      })
      await attached
    }

    socket.event('A', 1)
    // The owner went on to 9 without this viewer; the frame after the snapshot beats its answer here.
    await attach(1, 9, () => socket.event('A', 10))
    // The same again up to 20, answered first.
    await attach(2, 20)
    socket.event('A', 21)

    expect(seen).toEqual(['A:1', 'A:10', 'A:21'])
    expect(socket.of('session.events.since')).toHaveLength(0)
  })

  it('leaves holes alone unless the client opted in', async () => {
    const { seen, socket } = await open(false)

    socket.event('A', 1)
    socket.event('A', 3)

    expect(seen).toEqual(['A:1', 'A:3'])
    expect(socket.of('session.events.since')).toHaveLength(0)
  })
})
