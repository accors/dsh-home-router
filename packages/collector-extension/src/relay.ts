/** Content script (isolated world): forwards the hook's messages to the background. */
import { ext } from './api.ts'
import { CHANNEL } from './channel.ts'

const g = globalThis as { __dshRouterRelay?: boolean }
if (!g.__dshRouterRelay) {
  g.__dshRouterRelay = true
  window.addEventListener('message', (e: MessageEvent) => {
    if (e.source !== window || e.data?.channel !== CHANNEL) return
    const msg = e.data.blocked ? { type: 'blocked', req: e.data.blocked } : { type: 'capture', req: e.data.req }
    ext.runtime.sendMessage(msg).catch(() => {})
  })
}
