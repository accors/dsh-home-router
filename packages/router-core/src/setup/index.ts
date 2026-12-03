/** One setup page per .env file, started when a tool finds the address or password missing. */
import { RouterError, type SetupTarget } from '../errors.ts'
import { startSetupServer, type SetupServer } from './server.ts'

export { discoverRouters, type Found } from './discover.ts'
export { writeEnvValues } from './env-file.ts'
export { SETUP_LIFETIME_MS, startSetupServer, type SetupInput, type SetupOptions, type SetupServer, type Verified } from './server.ts'

const open = new Map<string, Promise<SetupServer>>()

/** The setup page's address, starting it if it is not already open. */
export function setupLink(target: SetupTarget): Promise<string> {
  const key = JSON.stringify([target.envFile, target.passwordKey])
  let server = open.get(key)
  if (!server) {
    server = startSetupServer({ target })
    open.set(key, server)
    void server.then((s) => s.done.finally(() => open.delete(key)), () => open.delete(key))
  }
  return server.then((s) => s.url)
}

/** A missing address or password gets the setup page's link, written for the assistant to pass on. */
export async function withSetupLink(err: unknown): Promise<unknown> {
  if (!(err instanceof RouterError) || !err.setup) return err
  let link: string
  try {
    link = await setupLink(err.setup)
  } catch {
    return err
  }
  return new RouterError(
    `${err.message}\n请把这个链接发给用户，让用户在浏览器里打开，填写路由器地址和密码：${link}\n` +
      '链接只能在运行本工具的这台电脑上打开，30 分钟内有效。不要让用户在对话里发密码。用户说填好后，再调用一次工具。',
    err.code,
    { cause: err },
  )
}
