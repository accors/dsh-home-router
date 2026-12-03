/** Staged settings for the router entry, plus the password written to the credential store on save. */
import {
  SettingsFormModel, settingsNumberField, settingsTextField,
  type SettingsFieldSpec, type SettingsFieldState, type SettingsFormActions, type SettingsFormScope, type SettingsFormShell,
} from '@deepseek-ai/dsh-client-ui-primitives'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { RouterSettings } from '@dsh-home-router/core/types'

export const DEFAULT_REF = 'ROUTER_PASSWORD'
const REF_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/

export interface RouterFormState extends SettingsFormShell {
  driver: SettingsFieldState
  url: SettingsFieldState
  username: SettingsFieldState
  password: SettingsFieldState
  insecure: SettingsFieldState
  timeoutMs: SettingsFieldState
  idleLogoutMs: SettingsFieldState
  passwordRef: SettingsFieldState
  envFile: SettingsFieldState
  /** Reference the password is stored under, as currently saved. */
  ref: string
  /** Saved URL, for the summary line. */
  savedUrl: string
}

export interface CredentialState {
  configured: boolean
  source?: string
}

/** The subset of the Host's credentials remote this page uses. */
export interface CredentialsRemote {
  describe(refs: string[]): Promise<{ ok: true; value: Record<string, { configured: boolean; source?: string }> } | { ok: false; error: unknown }>
  set(ref: string, value: string): Promise<{ ok: boolean }>
}

export interface RouterFormInjected extends SettingsFormActions {
  hooks: { routerForm: SnapshotStore<RouterFormState>; credential: SnapshotStore<CredentialState> }
}

function textField(field: string, valid: (text: string) => boolean): SettingsFieldSpec {
  const base = settingsTextField(field)
  return { ...base, parse: (text) => (text.trim() === '' || valid(text.trim()) ? base.parse(text) : undefined) }
}

/** Booleans ride the text draft as "on" / "off". */
function switchField(field: string): SettingsFieldSpec {
  return {
    field,
    format: (value) => (value === true ? 'on' : 'off'),
    parse: (text) => (text === 'on' ? { kind: 'set', value: true } : text === 'off' ? { kind: 'set', value: false } : undefined),
  }
}

export class RouterForm {
  private readonly form: SettingsFormModel<RouterSettings>
  private readonly state: SnapshotStore<RouterFormState>
  readonly credential = createSnapshotStore<CredentialState>({ configured: false })
  private reads = 0

  constructor(private readonly scope: SettingsFormScope<RouterSettings>, private readonly credentials: CredentialsRemote) {
    this.form = new SettingsFormModel(scope, [
      settingsTextField('driver'),
      textField('url', (t) => /^https?:\/\/[^/\s]+/i.test(t)),
      settingsTextField('username'),
      switchField('insecure'),
      settingsNumberField('timeoutMs'),
      settingsNumberField('idleLogoutMs'),
      textField('passwordRef', (t) => REF_PATTERN.test(t)),
      settingsTextField('envFile'),
    ], [{ field: 'password', write: (text) => this.writePassword(text) }])
    const fields = ['driver', 'url', 'username', 'password', 'insecure', 'timeoutMs', 'idleLogoutMs', 'passwordRef', 'envFile'] as const
    this.state = this.form.bind(() => ({
      ...this.form.shell(),
      ...Object.fromEntries(fields.map((f) => [f, this.form.field(f)])) as Pick<RouterFormState, typeof fields[number]>,
      ref: this.ref(),
      savedUrl: this.scope.getSnapshot().value?.url ?? '',
    }))
  }

  /** The saved reference; a staged, unsaved change takes effect after the save that writes it. */
  ref(): string {
    const ref = this.scope.getSnapshot().value?.passwordRef
    return ref && REF_PATTERN.test(ref) ? ref : DEFAULT_REF
  }

  /** Re-read whether the Host holds a password under the current reference; never reads the value. */
  async refreshCredential(): Promise<void> {
    const seq = ++this.reads
    const ref = this.ref()
    const res = await this.credentials.describe([ref])
    if (seq !== this.reads || !res.ok) return
    const info = res.value[ref]
    this.credential.set({ configured: info?.configured ?? false, source: info?.source })
  }

  private async writePassword(text: string): Promise<boolean> {
    // Written under the reference already saved: the section's own edits land in the same save, after this.
    const res = await this.credentials.set(this.ref(), text)
    await this.refreshCredential()
    return res.ok && this.credential.getSnapshot().configured
  }

  inject(): RouterFormInjected {
    return { hooks: { routerForm: this.state, credential: this.credential }, ...this.form.actions() }
  }

  dispose(): void {
    this.form.dispose()
  }
}
