/** Read-only access to home routers through their own web consoles, one driver per brand. */
export { AUTO_DRIVER, AUTO_LABEL, DRIVER_LABELS } from './drivers/catalog.ts'
export { detectDriver } from './drivers/detect.ts'
export { DRIVERS } from './drivers/index.ts'
export { RouterError, type ErrorCode } from './errors.ts'
export { createSession, type RouterSession } from './session.ts'
export { DEFAULT_ENV_FILE, DEFAULT_PASSWORD_REF, parseEnv, resolveSettings, type Resolved, type SecretLookup } from './settings.ts'
export { checkArgs, TOOLS, type OutputSchema, type ParamSpec, type ToolSpec } from './tools.ts'
export type * from './types.ts'
