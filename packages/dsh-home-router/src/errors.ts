import { HarnessError } from '@deepseek-ai/dsh-error'

export type ErrorCode =
  | 'ROUTER_CONFIG'
  | 'ROUTER_NETWORK'
  | 'ROUTER_HTTP'
  | 'ROUTER_LOGIN_REJECTED'
  | 'ROUTER_LOGIN_LOCKED'
  | 'ROUTER_SESSION_BUSY'
  | 'ROUTER_NOT_SUPPORTED'
  | 'ROUTER_PAGE_ERROR'
  | 'ROUTER_NOT_FOUND'

export class RouterError extends HarnessError {
  constructor(message: string, code: ErrorCode, options?: ErrorOptions) {
    super(message, code, options)
    this.name = 'RouterError'
  }
}
