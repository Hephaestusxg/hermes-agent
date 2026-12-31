/**
 * A live turn whose last frames were lost on a socket that still looks healthy.
 *
 * Any inbound frame keeps the connection's heartbeat alive, so one chat can miss its reply and its
 * turn's end while the others stream. The shared client notices a hole when a later frame of that chat
 * arrives; a lost LAST frame has none after it. So a live turn whose cursor has not moved for a while is
 * read from its owner (`JsonRpcGatewayClient.catchUpSession`). A turn that is only quiet (a long command,
 * a slow model) gets an answer with nothing newer: no change, asked again after a doubling wait.
 */

import type { HermesGateway } from '@/api/client'

import { gatewayState } from './gateway-registry-state'
import { isOpen } from './gateway-socket-entry'
import { $sessionStates, isLiveTurnAwaitingEvents } from './session-states'

/** How long a live turn stays quiet before its owner is asked whether anything was missed. */
export const QUIET_TURN_READ_MS = 12_000
/** The longest wait between two reads of one turn that stays quiet. */
export const QUIET_TURN_READ_MAX_MS = 60_000
const TICK_MS = 3_000

interface QuietTurn {
  /** When the cursor was last seen to move, or its owner last asked. */
  at: number
  seq: number
  wait: number
}

const quietTurns = new Map<string, QuietTurn>()
let ticker: ReturnType<typeof setInterval> | null = null

/** The open socket that delivered the most of *runtimeId*'s events, and how far. */
function deliveringGateway(runtimeId: string): { gateway: HermesGateway; seq: number } | null {
  const { primaryGateway, secondaries } = gatewayState()
  let found: { gateway: HermesGateway; seq: number } | null = null

  for (const gateway of [primaryGateway, ...[...secondaries.values()].map(entry => entry.gateway)]) {
    const seq = isOpen(gateway) ? gateway?.getSeqWatermarks()[runtimeId] : undefined

    if (gateway && seq !== undefined && seq > (found?.seq ?? -1)) {
      found = { gateway, seq }
    }
  }

  return found
}

export function readQuietLiveTurns(now = Date.now()): void {
  const live = Object.entries($sessionStates.get()).filter(([, state]) => isLiveTurnAwaitingEvents(state))

  for (const runtimeId of quietTurns.keys()) {
    if (!live.some(([id]) => id === runtimeId)) {
      quietTurns.delete(runtimeId)
    }
  }

  for (const [runtimeId] of live) {
    const delivered = deliveringGateway(runtimeId)
    const quiet = quietTurns.get(runtimeId)

    if (!delivered) {
      continue
    }

    if (quiet?.seq !== delivered.seq) {
      quietTurns.set(runtimeId, { at: now, seq: delivered.seq, wait: QUIET_TURN_READ_MS })
    } else if (now - quiet.at >= quiet.wait) {
      quiet.at = now
      quiet.wait = Math.min(quiet.wait * 2, QUIET_TURN_READ_MAX_MS)
      void delivered.gateway.catchUpSession(runtimeId)
    }
  }

  if (live.length === 0 && ticker) {
    clearInterval(ticker)
    ticker = null
  }
}

/** Watch live turns for as long as the window runs. */
export function watchQuietLiveTurns(): () => void {
  const stop = $sessionStates.subscribe(states => {
    if (!ticker && Object.values(states).some(isLiveTurnAwaitingEvents)) {
      ticker = setInterval(() => readQuietLiveTurns(), TICK_MS)
    }
  })

  return () => {
    stop()

    if (ticker) {
      clearInterval(ticker)
      ticker = null
    }
  }
}
