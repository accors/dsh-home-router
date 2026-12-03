/** A tiny element helper; no framework needed for two small pages. */
type Child = Node | string | false | null | undefined
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> & { class?: string } = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag)
  const { class: cls, ...rest } = props
  if (cls) el.className = cls
  Object.assign(el, rest)
  for (const c of children) if (c) el.append(c)
  return el
}

/** A button that needs a second click within 4 s; avoids confirm() dialogs. */
export function confirmButton(label: string, again: string, onConfirm: () => void, cls = 'danger'): HTMLButtonElement {
  let armed = false
  const b = h('button', { class: cls, textContent: label })
  b.onclick = () => {
    if (armed) return onConfirm()
    armed = true
    b.textContent = again
    setTimeout(() => { armed = false; b.textContent = label }, 4000)
  }
  return b
}
