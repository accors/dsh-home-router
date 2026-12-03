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

/** A failure the model should see as is: the message is written for it, the code says what kind. */
export class RouterError extends Error {
  readonly code: ErrorCode

  constructor(message: string, code: ErrorCode, options?: ErrorOptions) {
    super(message, options)
    this.name = 'RouterError'
    this.code = code
  }
}
