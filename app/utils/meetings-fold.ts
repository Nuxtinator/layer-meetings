// Collapsible headings for the meeting notes, like Google Docs: every heading
// gets a chevron that folds what sits under it (up to the next heading of the
// same or a higher level). Folding is a way of viewing the notes, not an edit:
// it lives in this person's browser (localStorage, per meeting), never in the
// shared document, so one person collapsing a section doesn't collapse it for
// everyone else. Agents need nothing new either: any heading they write folds.
//
// A heading is remembered by its level, text and how many identical headings
// come before it. Renaming a folded heading here keeps it folded (positions
// are mapped through the edit); after a change from someone else the heading
// is found again by that key.
import { Extension } from '@tiptap/core'
import type { Node as PMNode } from '@tiptap/pm/model'
import { Plugin, PluginKey, TextSelection } from '@tiptap/pm/state'
import type { EditorState, Transaction } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import type { EditorView } from '@tiptap/pm/view'
import { ySyncPluginKey } from '@tiptap/y-tiptap'

interface FoldHeading {
  key: string
  /** Position of the heading node. */
  pos: number
  /** End of the heading node. */
  end: number
  /** Index of the first and one past the last top-level block it folds. */
  from: number
  to: number
}

interface FoldState {
  collapsed: Set<string>
  headings: FoldHeading[]
  /** Position and end of each top-level block, by index. */
  blocks: { pos: number, end: number }[]
  decorations: DecorationSet
}

type FoldMeta = { toggle: string } | { set: string[] }

export const meetingsFoldKey = new PluginKey<FoldState>('meetingsFold')

const MAX_REMEMBERED = 300

function scan(doc: PMNode): { headings: FoldHeading[], blocks: { pos: number, end: number }[] } {
  const blocks: { pos: number, end: number }[] = []
  const levels: (number | null)[] = []
  const keys: (string | null)[] = []
  const seen = new Map<string, number>()
  doc.forEach((node, offset) => {
    blocks.push({ pos: offset, end: offset + node.nodeSize })
    if (node.type.name === 'heading') {
      const level = Number(node.attrs.level ?? 1)
      const base = `${level}:${node.textContent.replace(/\s+/g, ' ').trim()}`
      const n = seen.get(base) ?? 0
      seen.set(base, n + 1)
      levels.push(level)
      keys.push(`${base}#${n}`)
    } else {
      levels.push(null)
      keys.push(null)
    }
  })
  const headings: FoldHeading[] = []
  levels.forEach((level, i) => {
    if (level === null) return
    let j = i + 1
    while (j < levels.length && (levels[j] === null || levels[j]! > level)) j++
    headings.push({ key: keys[i]!, pos: blocks[i]!.pos, end: blocks[i]!.end, from: i + 1, to: j })
  })
  return { headings, blocks }
}

const CHEVRON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>'

function toggleWidget(key: string, folded: boolean) {
  return (view: EditorView) => {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'meetings-fold-toggle'
    button.contentEditable = 'false'
    button.setAttribute('aria-expanded', String(!folded))
    button.setAttribute('aria-label', folded ? 'Expand section' : 'Collapse section')
    button.title = folded ? 'Expand section' : 'Collapse section'
    button.innerHTML = CHEVRON
    button.addEventListener('mousedown', e => e.preventDefault())
    button.addEventListener('click', (e) => {
      e.preventDefault()
      view.dispatch(view.state.tr.setMeta(meetingsFoldKey, { toggle: key } satisfies FoldMeta))
    })
    return button
  }
}

function build(doc: PMNode, collapsed: Set<string>): FoldState {
  const { headings, blocks } = scan(doc)
  const decos: Decoration[] = []
  const hidden = new Set<number>()
  for (const h of headings) {
    if (h.from >= h.to) continue // nothing under it to fold
    const folded = collapsed.has(h.key)
    decos.push(Decoration.widget(h.pos + 1, toggleWidget(h.key, folded), {
      side: -1,
      key: `fold:${h.key}:${folded ? 1 : 0}`,
      ignoreSelection: true,
      stopEvent: () => true
    }))
    decos.push(Decoration.node(h.pos, h.end, { class: folded ? 'meetings-fold-heading is-folded' : 'meetings-fold-heading' }))
    if (folded) for (let i = h.from; i < h.to; i++) hidden.add(i)
  }
  for (const i of hidden) {
    const b = blocks[i]!
    decos.push(Decoration.node(b.pos, b.end, { class: 'meetings-folded' }))
  }
  return { collapsed, headings, blocks, decorations: DecorationSet.create(doc, decos) }
}

/** Every heading that has something under it to fold. */
function foldableKeys(state: FoldState): string[] {
  return state.headings.filter(h => h.from < h.to).map(h => h.key)
}

function apply(tr: Transaction, prev: FoldState, newState: EditorState): FoldState {
  const meta = tr.getMeta(meetingsFoldKey) as FoldMeta | undefined
  let collapsed = prev.collapsed
  let changed = false

  if (tr.docChanged) {
    // Follow a folded heading through a local edit that renames it.
    let next: Set<string> | null = null
    const after = scan(tr.doc).headings
    for (const h of prev.headings) {
      if (!collapsed.has(h.key)) continue
      const mapped = tr.mapping.mapResult(h.pos, 1)
      if (mapped.deleted) continue
      const now = after.find(a => a.pos === mapped.pos)
      if (now && now.key !== h.key && !after.some(a => a.key === h.key)) {
        next ??= new Set(collapsed)
        next.delete(h.key)
        next.add(now.key)
      }
    }
    if (next) collapsed = next
    changed = true
  }

  if (meta && 'toggle' in meta) {
    collapsed = new Set(collapsed)
    if (collapsed.has(meta.toggle)) collapsed.delete(meta.toggle)
    else collapsed.add(meta.toggle)
    changed = true
  } else if (meta && 'set' in meta) {
    collapsed = new Set(meta.set)
    changed = true
  }

  let state = changed || tr.docChanged ? build(newState.doc, collapsed) : prev

  // The cursor landed in folded text (Enter at the end of a folded heading,
  // a search, a click on a link to it): unfold around it, as Google Docs does.
  const remote = (tr.getMeta(ySyncPluginKey) as { isChangeOrigin?: boolean } | undefined)?.isChangeOrigin
  // Enter splits without setting the selection, so a local edit counts too.
  if ((tr.selectionSet || tr.docChanged) && !remote && newState.selection.empty) {
    const head = newState.selection.head
    const opened = state.headings.filter(h => state.collapsed.has(h.key) && h.from < h.to
      && head > state.blocks[h.from]!.pos && head < state.blocks[h.to - 1]!.end)
    if (opened.length) {
      const next = new Set(state.collapsed)
      for (const h of opened) next.delete(h.key)
      state = build(newState.doc, next)
    }
  }
  return state
}

export interface MeetingsFoldOptions {
  /** localStorage key for this person's folded headings, e.g. per meeting. */
  storageKey: string
  /** Told the foldable headings and how many are folded, after every change. */
  onChange?: (info: { foldable: number, folded: number, outlined: boolean }) => void
  /** Hands over the editor view so the page can collapse or expand all. */
  onView?: (view: EditorView | null) => void
}

function load(storageKey: string): Set<string> {
  try {
    const raw = localStorage.getItem(storageKey)
    const list = raw ? JSON.parse(raw) : []
    return new Set(Array.isArray(list) ? list.filter((k): k is string => typeof k === 'string') : [])
  } catch {
    return new Set()
  }
}

function save(storageKey: string, collapsed: Set<string>) {
  try {
    if (collapsed.size === 0) localStorage.removeItem(storageKey)
    else localStorage.setItem(storageKey, JSON.stringify([...collapsed].slice(-MAX_REMEMBERED)))
  } catch {
    // Storage full or blocked: folding still works for this visit.
  }
}

export const MeetingsFold = Extension.create<MeetingsFoldOptions>({
  name: 'meetingsFold',

  addOptions() {
    return { storageKey: 'meetings-notes-folded' }
  },

  addProseMirrorPlugins() {
    const { storageKey, onChange, onView } = this.options
    const report = (s: FoldState) => onChange?.({
      foldable: foldableKeys(s).length,
      folded: foldableKeys(s).filter(k => s.collapsed.has(k)).length,
      outlined: outlineKeys(s).every(k => s.collapsed.has(k))
    })
    return [new Plugin<FoldState>({
      key: meetingsFoldKey,
      state: {
        init: (_config, state) => build(state.doc, load(storageKey)),
        apply: (tr, prev, _old, newState) => apply(tr, prev, newState)
      },
      props: {
        decorations: state => meetingsFoldKey.getState(state)?.decorations
      },
      // Folding a section with the cursor in it leaves the cursor at the end of its heading.
      appendTransaction(trs, _old, newState) {
        if (!trs.some(tr => tr.getMeta(meetingsFoldKey))) return null
        const state = meetingsFoldKey.getState(newState)!
        const { from, to } = newState.selection
        const hiding = state.headings.find(h => state.collapsed.has(h.key) && h.from < h.to
          && to > state.blocks[h.from]!.pos && from < state.blocks[h.to - 1]!.end)
        return hiding ? newState.tr.setSelection(TextSelection.create(newState.doc, hiding.end - 1)) : null
      },
      view(view) {
        onView?.(view)
        report(meetingsFoldKey.getState(view.state)!)
        return {
          update(v, prevState) {
            const next = meetingsFoldKey.getState(v.state)!
            const before = meetingsFoldKey.getState(prevState)
            if (before === next) return
            if (before?.collapsed !== next.collapsed) save(storageKey, next.collapsed)
            report(next)
          },
          destroy() {
            onView?.(null)
          }
        }
      }
    })]
  }
})

/**
 * Folding every heading leaves only the outline: each section that has no
 * heading under it folds, and a heading over others stays open so every
 * heading still shows (a notes title over the whole agenda would otherwise
 * fold everything into one line).
 */
function outlineKeys(state: FoldState): string[] {
  return state.headings
    .filter(h => h.from < h.to && !state.headings.some(o => o.pos > h.pos && o.pos < state.blocks[h.to - 1]!.end))
    .map(h => h.key)
}

/** Folds the notes to their outline (true) or opens every heading (false). */
export function setAllMeetingsFolds(view: EditorView, folded: boolean) {
  const state = meetingsFoldKey.getState(view.state)
  if (!state) return
  const set = folded ? outlineKeys(state) : []
  view.dispatch(view.state.tr.setMeta(meetingsFoldKey, { set } satisfies FoldMeta))
}
