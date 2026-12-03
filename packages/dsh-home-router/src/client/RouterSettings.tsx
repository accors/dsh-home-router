/** The router entry's page on the Plugins page: address, account, password and connection options. */
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import { useId } from 'react'
import { SettingsForm, SettingsSecretField, SettingsValueField, Switch } from '@deepseek-ai/dsh-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { AUTO_DRIVER, AUTO_LABEL, DRIVER_LABELS } from '@dsh-home-router/core/catalog'
import type { RouterFormInjected, RouterFormState } from './form.ts'
import { formLabels, type NS } from './locales.ts'

export type RouterSettingsProps = PropsRuntime<'plugins.row.config'> & PropsLocale<typeof NS> & InjectFace<RouterFormInjected>

const row = { display: 'flex', flexDirection: 'column', gap: 4 } as const
const muted = { opacity: 0.7, fontSize: '0.9em', margin: 0 } as const

export function RouterSettings(props: RouterSettingsProps) {
  const { t } = props
  const state = props.useRouterForm((s: RouterFormState) => s)
  const credential = props.useCredential((s) => s)
  const ids = { driver: useId(), url: useId(), username: useId(), password: useId(), timeout: useId(), idle: useId(), ref: useId(), env: useId() }

  if (props.view === 'summary') return <>{state.savedUrl ? t('summary', { url: state.savedUrl }) : t('summaryUnset')}</>

  const disabled = !state.writable || state.saving
  const common = { overriddenLabel: t('overridden'), resetLabel: t('reset'), disabled }
  const value = (field: keyof RouterFormState & string, label: string, id: string, hint: string, invalidLabel = '') => {
    const f = state[field] as RouterFormState['url']
    return <SettingsValueField id={id} label={label} hint={hint} {...f} {...common} invalidLabel={invalidLabel}
      onEdit={(text) => { props.edit(field, text) }} onReset={() => { props.resetField(field) }} />
  }
  const drivers = [[AUTO_DRIVER, AUTO_LABEL], ...Object.entries(DRIVER_LABELS)]

  return <SettingsForm labels={formLabels(t)} state={state} onSave={props.save} onDiscard={props.discard}>
    <p style={muted}>{t('intro')}</p>
    <div style={row}>
      <label htmlFor={ids.driver}>{t('driver')}</label>
      <select id={ids.driver} value={state.driver.text || AUTO_DRIVER} disabled={disabled || drivers.length < 2}
        onChange={(e) => { props.edit('driver', e.target.value) }}>
        {drivers.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
      </select>
    </div>
    {value('url', t('url'), ids.url, t('urlHint'), t('invalidUrl'))}
    {value('username', t('username'), ids.username, t('usernameHint'))}
    <SettingsSecretField id={ids.password} label={t('password')} hint={t('passwordHint', { ref: state.ref })}
      text={state.password.text} disabled={disabled} configured={credential.configured}
      stateLabel={credential.configured ? t('passwordSet', { source: credential.source ?? '?' }) : t('passwordUnset')}
      onEdit={(text) => { props.edit('password', text) }} />
    <Switch label={t('insecure')} checked={state.insecure.text === 'on'} disabled={disabled}
      onChange={(next) => { props.edit('insecure', next ? 'on' : 'off') }} />
    {value('timeoutMs', t('timeoutMs'), ids.timeout, '', t('invalidNumber'))}
    {value('idleLogoutMs', t('idleLogoutMs'), ids.idle, t('idleLogoutHint'), t('invalidNumber'))}
    <details>
      <summary>{t('advanced')}</summary>
      {value('passwordRef', t('passwordRef'), ids.ref, t('passwordRefHint'), t('invalidRef'))}
      {value('envFile', t('envFile'), ids.env, t('envFileHint'))}
    </details>
  </SettingsForm>
}
