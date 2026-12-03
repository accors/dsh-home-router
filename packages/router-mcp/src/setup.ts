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

export async function runSetup(): Promise<number> {
  const envFile = envFilePath({})
  const page = await startSetupServer({ target: { envFile, passwordKey: DEFAULT_PASSWORD_REF } })
  console.log(`请在浏览器里打开这个页面，填写路由器地址和密码（30 分钟内有效）：\n${page.url}\n`)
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
