/** Minimal parser for the router's XML responses (`<ajax_response_xml_root>` with ParaName/ParaValue pairs). */

import type { Json } from '../../types.ts'

interface XNode {
  name: string
  text: string
  children: XNode[]
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }

function decode(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-z]+);/g, (m, e: string) => {
    if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10))
    return ENTITIES[e] ?? m
  })
}

function tree(xml: string): XNode {
  const root: XNode = { name: '', text: '', children: [] }
  const stack = [root]
  const re = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[([\s\S]*?)\]\]>|<(\/?)([A-Za-z_][\w.:-]*)[^>]*?(\/?)>|([^<]+)/g
  for (let m: RegExpExecArray | null; (m = re.exec(xml)); ) {
    const top = stack[stack.length - 1]
    const [, cdata, close, name, selfClose, text] = m
    if (cdata !== undefined) top.text += cdata
    else if (text !== undefined) top.text += decode(text)
    else if (name !== undefined) {
      if (close) {
        if (stack.length > 1) stack.pop()
      } else {
        const node: XNode = { name, text: '', children: [] }
        top.children.push(node)
        if (!selfClose) stack.push(node)
      }
    }
  }
  return root
}

// An <Instance> of ParaName/ParaValue pairs becomes one object, an element holding only
// Instances becomes a list, and repeated tags become lists.
function convert(n: XNode): Json {
  if (n.children.length === 0) return n.text.trim()
  if (n.name === 'Instance') {
    const obj: Record<string, Json> = {}
    let key = ''
    for (const c of n.children) {
      if (c.name === 'ParaName') key = c.text.trim()
      else if (c.name === 'ParaValue') obj[key] = c.text.trim()
      else obj[c.name] = convert(c)
    }
    return obj
  }
  if (n.children.every((c) => c.name === 'Instance')) return n.children.map(convert)
  const counts = new Map<string, number>()
  for (const c of n.children) counts.set(c.name, (counts.get(c.name) ?? 0) + 1)
  const obj: Record<string, Json> = {}
  for (const c of n.children) {
    const v = convert(c)
    if ((counts.get(c.name) ?? 0) > 1) ((obj[c.name] ??= []) as Json[]).push(v)
    else obj[c.name] = v
  }
  return obj
}

/** Returns the contents of the response's root element as an object. */
export function parseXML(xml: string): Record<string, Json> {
  const root = tree(xml)
  const top = root.children.length === 1 ? convert(root.children[0]) : convert(root)
  return top && typeof top === 'object' && !Array.isArray(top) ? top : {}
}
