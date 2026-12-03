/** The router tab in dsh's right sidebar: four headline numbers, the online devices, a refresh button and auto refresh. */
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Button, StateDot } from '@deepseek-ai/dsh-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { Device, RouterStatus } from '@dsh-home-router/core/types'
import type { NS } from './locales.ts'
import type { Overview } from './overview.ts'

export interface RouterTabInjected {
  load(signal: AbortSignal): Promise<Overview>
}

export type RouterTabProps = PropsRuntime<'sidebar.right.pane.tab'> & PropsLocale<typeof NS> & InjectFace<RouterTabInjected>

type View = { phase: 'loading'; last?: Overview } | { phase: 'done'; data: Overview }

/** Seconds between automatic reads, counted from the end of the previous one so a slow router never stacks reads. */
export const AUTO_REFRESH_SECONDS = 10

/** Whether the page itself is in the foreground (a hidden window or minimised app stops the reads). */
function usePageVisible(): boolean {
  const [visible, setVisible] = useState(() => typeof document === 'undefined' || document.visibilityState === 'visible')
  useEffect(() => {
    const update = () => setVisible(document.visibilityState === 'visible')
    document.addEventListener('visibilitychange', update)
    return () => document.removeEventListener('visibilitychange', update)
  }, [])
  return visible
}

/** Kbps as the routers report it, shown in the larger unit once it passes 1000. */
export function rate(kbps: number | undefined): string {
  if (kbps === undefined) return '—'
  return kbps >= 1000 ? `${(kbps / 1000).toFixed(kbps >= 10000 ? 0 : 1)} Mbps` : `${Math.round(kbps)} Kbps`
}

const page = { display: 'flex', flexDirection: 'column', gap: 12, padding: 12, height: '100%', overflow: 'auto', boxSizing: 'border-box' } as const
const bar = { display: 'flex', alignItems: 'center', gap: 8 } as const
const grid = { display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 8 } as const
const card = { border: '1px solid color-mix(in srgb, currentColor 15%, transparent)', borderRadius: 8, padding: '8px 10px' } as const
const label = { opacity: 0.65, fontSize: '0.85em' } as const
const big = { fontSize: '1.25em', fontWeight: 600, marginTop: 2, display: 'flex', alignItems: 'center', gap: 6 } as const
const muted = { opacity: 0.65, fontSize: '0.85em', margin: 0 } as const
const table = { width: '100%', borderCollapse: 'collapse', fontSize: '0.9em' } as const
const th = { textAlign: 'left', fontWeight: 500, opacity: 0.65, padding: '4px 6px', borderBottom: '1px solid color-mix(in srgb, currentColor 15%, transparent)' } as const
const td = { padding: '4px 6px', verticalAlign: 'top', overflowWrap: 'anywhere' } as const

export function RouterTab(props: RouterTabProps) {
  const { t, load } = props
  const { tab } = props.useTabInfo()
  const [view, setView] = useState<View>({ phase: 'loading' })
  const [auto, setAuto] = useState(true)
  const running = useRef<AbortController | undefined>(undefined)
  const pageVisible = usePageVisible()

  const refresh = useCallback(() => {
    if (running.current) return // one read at a time: routers often allow a single admin session
    const controller = new AbortController()
    running.current = controller
    const stop = () => controller.abort()
    tab.signal.addEventListener('abort', stop)
    setView((v) => ({ phase: 'loading', last: v.phase === 'done' ? v.data : v.last }))
    load(controller.signal)
      .catch((err: unknown): Overview => ({ ok: false, code: 'FETCH', message: err instanceof Error ? err.message : String(err) }))
      .then((data) => { if (!controller.signal.aborted) setView({ phase: 'done', data }) })
      .finally(() => {
        tab.signal.removeEventListener('abort', stop)
        if (running.current === controller) running.current = undefined
      })
  }, [load, tab.signal])

  // Read once when the tab first opens.
  useEffect(() => { refresh() }, [refresh])
  useEffect(() => tab.actions.bindCommands({ refresh }), [tab.actions, refresh])
  // Unmounting drops the read; clearing it lets a remount (React's development double mount) read again.
  useEffect(() => () => {
    running.current?.abort()
    running.current = undefined
  }, [])

  const loading = view.phase === 'loading'
  const data = view.phase === 'done' ? view.data : view.last
  // An error pauses the timer: a busy session or a rejected login must not be retried on its own (lockouts).
  const failed = view.phase === 'done' && !view.data.ok
  const ticking = auto && tab.visible && pageVisible && !failed

  // While ticking, read again AUTO_REFRESH_SECONDS after each read ends. Off screen nothing runs, so the
  // driver's idle logout frees the router's admin session.
  useEffect(() => {
    if (!ticking || loading) return
    const timer = setTimeout(refresh, AUTO_REFRESH_SECONDS * 1000)
    return () => clearTimeout(timer)
  }, [ticking, loading, refresh])

  return (
    <div style={page}>
      <div style={bar}>
        <strong style={{ flex: 1 }}>{t('tabTitle')}</strong>
        <label style={{ ...label, display: 'flex', alignItems: 'center', gap: 4, cursor: 'pointer' }} title={t('autoRefreshHint', { seconds: AUTO_REFRESH_SECONDS })}>
          <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.currentTarget.checked)} />
          {t('autoRefresh')}
        </label>
        <Button variant="outline" size="sm" onClick={refresh} disabled={loading}>{loading ? t('loading') : t('refresh')}</Button>
      </div>
      {!data && loading && <p style={muted}>{t('loading')}</p>}
      {data && !data.ok && (
        <p style={{ ...muted, opacity: 1 }} role="alert">
          <StateDot state="error" /> {t('readFailed', { code: data.code, message: data.message })}
        </p>
      )}
      {failed && auto && <p style={muted}>{t('autoPaused')}</p>}
      {data?.ok && <Content t={t} data={data} />}
    </div>
  )
}

function Content({ t, data }: { t: RouterTabProps['t']; data: Extract<Overview, { ok: true }> }) {
  const status = data.status as RouterStatus
  const devices = ((data.devices as { devices?: Device[] }).devices ?? [])
    .slice()
    .sort((a, b) => (b.down_kbps ?? 0) + (b.up_kbps ?? 0) - ((a.down_kbps ?? 0) + (a.up_kbps ?? 0)) || (a.name ?? a.mac).localeCompare(b.name ?? b.mac))
  const wan = status.wan_connected === null ? 'idle' : status.wan_connected ? 'done' : 'error'
  return (
    <>
      <div style={grid}>
        <div style={card}>
          <div style={label}>{t('wan')}</div>
          <div style={big}><StateDot state={wan} />{status.wan_connected === null ? t('unknown') : status.wan_connected ? t('connected') : t('disconnected')}</div>
        </div>
        <div style={card}>
          <div style={label}>{t('onlineDevices')}</div>
          <div style={big}>{status.online_devices ?? devices.length}</div>
        </div>
        <div style={card}>
          <div style={label}>{t('wanRate')}</div>
          <div style={{ ...big, fontSize: '1em' }}>↓ {rate(status.wan_down_kbps)}<br />↑ {rate(status.wan_up_kbps)}</div>
        </div>
        <div style={card}>
          <div style={label}>{t('meshNodes')}</div>
          <div style={big}>{status.mesh_nodes ?? '—'}</div>
        </div>
      </div>
      <p style={muted}>
        {t('updatedAt', { time: new Date(data.at).toLocaleTimeString() })} · {t('driverInUse', { driver: status.driver ?? '?' })}
        {status.experimental ? ` · ${t('experimental')}` : ''}
      </p>
      {devices.length === 0 ? <p style={muted}>{t('noDevices')}</p> : (
        <table style={table}>
          <thead>
            <tr><th style={th}>{t('colName')}</th><th style={th}>{t('colIp')}</th><th style={th}>{t('colBand')}</th><th style={th}>{t('colRate')}</th></tr>
          </thead>
          <tbody>
            {devices.map((d) => (
              <tr key={d.mac}>
                <td style={td} title={d.mac}>{d.name || d.hostname || d.mac}</td>
                <td style={td}>{d.ip ?? '—'}</td>
                <td style={td}>{d.band === 'wired' ? t('wired') : (d.band ?? '—')}</td>
                <td style={td}>{d.down_kbps === undefined && d.up_kbps === undefined ? '—' : <>↓ {rate(d.down_kbps)}<br />↑ {rate(d.up_kbps)}</>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  )
}
