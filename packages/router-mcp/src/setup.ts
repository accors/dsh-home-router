/** `home-router-mcp setup`: opens the setup page in the browser and waits until the settings are saved. */
import { spawn } from 'node:child_process'
import { DEFAULT_PASSWORD_REF, envFilePath, startSetupServer } from '@dsh-home-router/core'

function openBrowser(url: string): void {
  const [cmd, args] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '""', url]]
    : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]]
  try {
    // cmd's start takes the first quoted argument as a window title, hence the empty one; verbatim keeps it as "".
    spawn(cmd, args, { stdio: 'ignore', detached: true, windowsHide: true, windowsVerbatimArguments: process.platform === 'win32' })
      .on('error', () => {})
      .unref()
  } catch {
    // No browser to open: the printed link still works.
  }
}

/** `--port N` or `--port=N`, or undefined for any free port; a bad value or unknown argument is an error message. */
export function parsePort(args: string[]): number | undefined | string {
  let value: string | undefined
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!
    if (a === '--port') value = args[++i] ?? ''
    else if (a.startsWith('--port=')) value = a.slice('--port='.length)
    else return `不认识的参数 ${a}，用法：home-router-mcp setup [--port 端口]`
  }
  if (value === undefined) return undefined
  return /^\d+$/.test(value) && Number(value) >= 1024 && Number(value) <= 65535 ? Number(value) : '--port 需要 1024 到 65535 之间的端口号'
}

export async function runSetup(args: string[] = []): Promise<number> {
  const port = parsePort(args)
  if (typeof port === 'string') {
    console.error(port)
    return 2
  }
  const envFile = envFilePath({})
  let page
  try {
    page = await startSetupServer({ target: { envFile, passwordKey: DEFAULT_PASSWORD_REF }, port })
  } catch (err) {
    console.error((err as Error).message)
    return 1
  }
  const { port: p } = new URL(page.url)
  console.log(`请在浏览器里打开这个页面，填写路由器地址和密码（30 分钟内有效）：\n${page.url}\n`)
  console.log(`页面只在这台机器上能打开。如果这台是 NAS 或远程主机，先在你的电脑上运行\n  ssh -N -o ExitOnForwardFailure=yes -L ${p}:127.0.0.1:${p} 用户名@这台主机的地址\n再在电脑的浏览器里打开上面的链接（地址要用 127.0.0.1，不能写成 localhost）。\n`)
  openBrowser(page.url)
  const keepAlive = setInterval(() => {}, 1 << 30)
  const result = await page.done
  clearInterval(keepAlive)
  if (!result) {
    console.log('页面已关闭，没有保存。')
    return 1
  }
  console.log(`已保存到 ${envFile}：${result.label}${result.online !== undefined ? `，在线 ${result.online} 台设备` : ''}`)
  return 0
}
