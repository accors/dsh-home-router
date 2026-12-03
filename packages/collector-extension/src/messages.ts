import type { FinalizeOptions, RawRequest } from '@dsh-home-router/sample-kit'

export type Message =
  | { type: 'capture'; req: RawRequest }
  | { type: 'status' }
  /** Sent by the popup before asking for the host permission: Firefox may close the popup during the prompt. */
  | { type: 'arm'; tabId: number; origin: string }
  | { type: 'start'; tabId: number; origin: string }
  | { type: 'stop' }
  | { type: 'clear' }

export interface Status {
  origin?: string
  recording: boolean
  startedAt?: number
  stoppedAt?: number
  requests: number
  bytes: number
  dropped: number
}

export type { FinalizeOptions }
