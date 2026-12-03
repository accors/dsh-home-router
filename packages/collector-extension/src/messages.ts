import type { Category, FinalizeOptions, PlannedRoute, RawRequest } from '@dsh-home-router/sample-kit'
import type { AutoBrowse } from './session.ts'

export type Message =
  | { type: 'capture'; req: RawRequest }
  | { type: 'blocked'; req: { method: string; url: string; reason: string } }
  /** expand: also open collapsed panels and tabs on each page (clicks their titles only). */
  | { type: 'auto-start'; paths: string[]; expand: boolean }
  | { type: 'auto-stop' }
  /** From the auto-browse script in the recorded tab. */
  | { type: 'auto-progress'; index: number }
  | { type: 'auto-done' }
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
  coverage: Category[]
  catalogStatus?: 'pending' | 'ready' | 'none'
  plan?: PlannedRoute[]
  auto?: AutoBrowse
  blocked: number
}

export type { FinalizeOptions }
