import type { SettingsFormLabels } from '@deepseek-ai/dsh-client-ui-primitives'

export const NS = 'homeRouter'

export const zh = {
  summary: '路由器：{url}',
  summaryUnset: '未设置路由器地址',
  intro: '只读查询家用路由器。密码保存在 dsh 的凭据存储里，不写进配置文件。',
  driver: '路由器类型',
  url: '管理地址',
  urlHint: '浏览器里打开路由器后台用的地址，如 http://192.168.5.1',
  invalidUrl: '请填写以 http:// 或 https:// 开头的地址',
  username: '管理员账号',
  usernameHint: '留空则自动从路由器读取',
  password: '管理密码',
  passwordHint: '保存后存入凭据存储（引用名 {ref}）。路由器多次输错会锁定登录，请仔细核对。',
  passwordSet: '已设置（来源：{source}）',
  passwordUnset: '未设置',
  insecure: 'HTTPS 自签名证书时跳过校验',
  timeoutMs: '请求超时（毫秒）',
  idleLogoutMs: '空闲自动退出（毫秒）',
  idleLogoutHint: '路由器同一时间只允许一个管理会话，空闲后退出可让浏览器正常登录；0 表示不退出',
  advanced: '高级',
  passwordRef: '密码引用名',
  passwordRefHint: '凭据存储/环境变量中的名字，默认 ROUTER_PASSWORD',
  envFile: '.env 文件路径',
  envFileHint: '命令行/无界面环境使用，默认 ~/.config/home-router/.env',
  invalidNumber: '请填写数字',
  invalidRef: '只能包含字母、数字和下划线，且不以数字开头',
  overridden: '已修改',
  reset: '恢复默认',
  unavailable: '插件未运行，无法编辑设置',
  readOnly: '当前配置不可写',
  saveFailed: '保存失败，请重试',
  save: '保存',
  saving: '正在保存…',
} as const

export type HomeRouterKey = keyof typeof zh

export const en: Record<HomeRouterKey, string> = {
  summary: 'Router: {url}',
  summaryUnset: 'Router address not set',
  intro: 'Read-only access to your home router. The password lives in the dsh credential store, never in config files.',
  driver: 'Router type',
  url: 'Admin address',
  urlHint: 'The address you open the router admin page with, e.g. http://192.168.5.1',
  invalidUrl: 'Enter an address starting with http:// or https://',
  username: 'Admin user',
  usernameHint: 'Leave empty to read it from the router',
  password: 'Admin password',
  passwordHint: 'Saved to the credential store (reference {ref}). Routers lock logins after repeated wrong passwords.',
  passwordSet: 'Set (source: {source})',
  passwordUnset: 'Not set',
  insecure: 'Skip certificate check for self-signed HTTPS',
  timeoutMs: 'Request timeout (ms)',
  idleLogoutMs: 'Idle logout (ms)',
  idleLogoutHint: 'Routers allow one admin session; logging out when idle keeps the browser usable. 0 keeps the session.',
  advanced: 'Advanced',
  passwordRef: 'Password reference',
  passwordRefHint: 'Name in the credential store / environment, default ROUTER_PASSWORD',
  envFile: '.env file',
  envFileHint: 'For CLI/headless use, default ~/.config/home-router/.env',
  invalidNumber: 'Enter a number',
  invalidRef: 'Letters, digits and underscores only, not starting with a digit',
  overridden: 'Changed',
  reset: 'Reset',
  unavailable: 'The plugin is not running, so its settings cannot be edited',
  readOnly: 'Settings are read-only',
  saveFailed: 'Save failed, try again',
  save: 'Save',
  saving: 'Saving…',
}

export function formLabels(t: (key: HomeRouterKey) => string): SettingsFormLabels {
  return { unavailable: t('unavailable'), readOnly: t('readOnly'), saveFailed: t('saveFailed'), save: t('save'), saving: t('saving') }
}
