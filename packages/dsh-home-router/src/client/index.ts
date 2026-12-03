/**
 * Browser half: the router entry's settings page on the Plugins page, and a "Router" tab in the
 * right sidebar that reads the status and online devices through the host half's owner-only route.
 * Section fields go through the Host's revision-fenced settings form; the password goes
 * to the credential store and only its presence ever comes back.
 */
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type { Context } from '@deepseek-ai/cordis'
import type { RouterSettings as SettingsValues } from '@dsh-home-router/core/types'
import { ENTRY_ID, PACKAGE_NAME, TAB_ID, TAB_KIND } from './ids.ts'
import { RouterForm, type CredentialsRemote } from './form.ts'
import { en, NS, zh, type HomeRouterKey } from './locales.ts'
import { fetchOverview } from './overview.ts'
import { RouterSettings } from './RouterSettings.tsx'
import { RouterTab } from './RouterTab.tsx'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    homeRouter: HomeRouterKey
  }
}

export const inject = ['slots', 'locale', 'remote', 'remote.credentials', 'configForms', 'sidebarRightTabs']

export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'home-router: dictionaries')
  const credentials = (ctx.remote as unknown as { credentials: CredentialsRemote }).credentials
  const form = new RouterForm(ctx.configForms.get<SettingsValues>(ENTRY_ID), credentials)
  ctx.effect(() => () => { form.dispose() }, 'home-router: form')

  const refresh = () => { void form.refreshCredential().catch(() => undefined) }
  refresh()
  ctx.effect(() => ctx.remote.$on('credentials/reference-updated', refresh), 'home-router: credential updates')
  ctx.effect(() => ctx.configForms.get<SettingsValues>(ENTRY_ID).subscribe(refresh), 'home-router: reference changes')

  ctx.effect(() => ctx.configForms.whileServed([ENTRY_ID], () => ctx.slots.inject('plugins.row.config', () => ctx.slots.register({
    name: 'plugins.row.config',
    key: `${PACKAGE_NAME}#${ENTRY_ID}`,
    locale: NS,
    inject: () => form.inject(),
  }, RouterSettings))), 'home-router: settings page')

  // The tab and its guide card exist only while the plugin runs, like the settings page.
  const t = ctx.locale.bind(NS)
  ctx.effect(() => ctx.configForms.whileServed([ENTRY_ID], () => ctx.sidebarRightTabs.register({
    id: TAB_ID,
    kind: TAB_KIND,
    title: () => t('tabTitle'),
    guide: [{ id: 'open', order: 90, title: () => t('tabTitle'), description: () => t('guideDescription') }],
  })), 'home-router: tab type')
  ctx.effect(() => ctx.configForms.whileServed([ENTRY_ID], () => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab',
    key: TAB_ID,
    locale: NS,
    inject: () => ({ load: fetchOverview }),
  }, RouterTab))), 'home-router: tab body')
}
