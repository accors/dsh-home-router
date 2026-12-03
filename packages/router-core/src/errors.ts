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

/** Where the setup page saves: the .env file and the name the password is read under. */
export interface SetupTarget {
  envFile: string
  passwordKey: string
}

/** A failure the model should see as is: the message is written for it, the code says what kind. */
export class RouterError extends Error {
  readonly code: ErrorCode
  /** Set when the address or password is simply missing: the setup page can write them to this .env file. */
  readonly setup?: SetupTarget

  constructor(message: string, code: ErrorCode, options?: ErrorOptions & { setup?: SetupTarget }) {
    super(message, options)
    this.name = 'RouterError'
    this.code = code
    if (options?.setup) this.setup = options.setup
  }
}
