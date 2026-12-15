// Comment highlights in the shared notes. The comments live outside the notes;
// this draws each open thread's text as a highlight (a decoration, never part
// of the document), from the thread's stored Yjs anchors. Positions are worked
// out again after every change to the notes, local or remote, and reported, so
// the panel can order threads as the notes read and spot text that is gone.
// Clicking highlighted text opens its thread; Mod-Alt-M comments on the selection.
import { Extension } from '@tiptap/core'
import { Plugin, PluginKey, TextSelection } from '@tiptap/pm/state'
import type { EditorState } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import type { EditorView } from '@tiptap/pm/view'
import { CellSelection } from '@tiptap/pm/tables'
import { absolutePositionToRelativePosition, relativePositionToAbsolutePosition, ySyncPluginKey } from '@tiptap/y-tiptap'
import * as Y from 'yjs'
import { fromBase64 } from 'lib0/buffer'
import {
  MEETINGS_MAX_QUOTE_CHARS,
  encodeMeetingsAnchorPos,
  resolveMeetingsAnchorPos,
  type MeetingsCommentAnchor
} from './meetings-comment-anchors'

export interface MeetingsCommentsInput {
  threads: { id: string, start: string, end: string }[]
  activeId: string | null
  draft: { start: string, end: string } | null
}

interface CommentsState {
  input: MeetingsCommentsInput
  decorations: DecorationSet
}

type CommentsMeta = { input: MeetingsCommentsInput } | { decorations: DecorationSet }

export const meetingsCommentsKey = new PluginKey<CommentsState>('meetingsComments')

const DRAFT_ID = 'draft'

interface YSyncState {
  doc: Y.Doc
  type: Y.XmlFragment
  binding: { mapping: Map<Y.AbstractType<unknown>, unknown> } | null
}

function ySync(state: EditorState): YSyncState | null {
  const y = ySyncPluginKey.getState(state) as YSyncState | undefined
  return y?.binding ? y : null
}

function resolve(y: YSyncState, value: string, size: number): number | null {
  if (!resolveMeetingsAnchorPos(y.doc, value)) return null
  const pos = relativePositionToAbsolutePosition(y.doc, y.type, Y.decodeRelativePosition(fromBase64(value)), y.binding!.mapping as never)
  return pos === null ? null : Math.max(0, Math.min(pos, size))
}

function range(y: YSyncState, state: EditorState, start: string, end: string): { from: number, to: number } | null {
  const size = state.doc.content.size
  const from = resolve(y, start, size)
  const to = resolve(y, end, size)
  if (from === null || to === null || from >= to) return null
  return state.doc.textBetween(from, to, ' ', ' ').trim() ? { from, to } : null
}

/** An anchor for the current selection, or null when it holds no text to comment on. */
export function meetingsSelectionAnchor(state: EditorState): MeetingsCommentAnchor | null {
  const { selection } = state
  if (selection.empty || selection instanceof CellSelection) return null
  const quote = state.doc.textBetween(selection.from, selection.to, '\n', ' ').replace(/\s+/g, ' ').trim()
  const y = ySync(state)
  if (!quote || !y) return null
  const at = (pos: number) => encodeMeetingsAnchorPos(absolutePositionToRelativePosition(pos, y.type, y.binding!.mapping as never))
  return {
    start: at(selection.from),
    end: at(selection.to),
    quote: quote.length > MEETINGS_MAX_QUOTE_CHARS ? `${quote.slice(0, MEETINGS_MAX_QUOTE_CHARS - 1)}…` : quote
  }
}

export function setMeetingsCommentsInput(view: EditorView, input: MeetingsCommentsInput) {
  view.dispatch(view.state.tr.setMeta(meetingsCommentsKey, { input } satisfies CommentsMeta).setMeta('addToHistory', false))
}

/** Brings a thread's highlighted text into view, opening any folded section around it. */
export function showMeetingsCommentText(view: EditorView, threadId: string): boolean {
  const state = meetingsCommentsKey.getState(view.state)
  const deco = state?.decorations.find(undefined, undefined, spec => spec.commentId === threadId)[0]
  if (!deco) return false
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, deco.from)))
  requestAnimationFrame(() => {
    const { node } = view.domAtPos(deco.from)
    const el = node instanceof Element ? node : node.parentElement
    el?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  })
  return true
}

export interface MeetingsCommentsOptions {
  /** Told where each thread's text now sits, after every change. */
  onPositions?: (positions: Map<string, { from: number, to: number } | null>) => void
  /** Clicked highlighted text: the thread to open. */
  onActivate?: (threadId: string) => void
  /** Mod-Alt-M: comment on the selection. */
  onComment?: () => void
  /** Hands over the editor view so the page can set the threads and show their text. */
  onView?: (view: EditorView | null) => void
}

export const MeetingsComments = Extension.create<MeetingsCommentsOptions>({
  name: 'meetingsComments',

  addKeyboardShortcuts() {
    return {
      'Mod-Alt-m': () => {
        this.options.onComment?.()
        return true
      }
    }
  },

  addProseMirrorPlugins() {
    const { onPositions, onActivate, onView } = this.options

    function recompute(view: EditorView) {
      const y = ySync(view.state)
      const current = meetingsCommentsKey.getState(view.state)
      if (!y || !current) return
      const { threads, activeId, draft } = current.input
      const positions = new Map<string, { from: number, to: number } | null>()
      const decos: Decoration[] = []
      for (const t of threads) {
        const at = range(y, view.state, t.start, t.end)
        positions.set(t.id, at)
        if (at) {
          decos.push(Decoration.inline(at.from, at.to, {
            class: t.id === activeId ? 'meetings-comment is-active' : 'meetings-comment'
          }, { commentId: t.id }))
        }
      }
      const draftAt = draft ? range(y, view.state, draft.start, draft.end) : null
      if (draftAt) decos.push(Decoration.inline(draftAt.from, draftAt.to, { class: 'meetings-comment is-active' }, { commentId: DRAFT_ID }))
      view.dispatch(view.state.tr
        .setMeta(meetingsCommentsKey, { decorations: DecorationSet.create(view.state.doc, decos) } satisfies CommentsMeta)
        .setMeta('addToHistory', false))
      onPositions?.(positions)
    }

    return [new Plugin<CommentsState>({
      key: meetingsCommentsKey,
      state: {
        init: () => ({ input: { threads: [], activeId: null, draft: null }, decorations: DecorationSet.empty }),
        apply(tr, prev) {
          const meta = tr.getMeta(meetingsCommentsKey) as CommentsMeta | undefined
          if (meta && 'decorations' in meta) return { input: prev.input, decorations: meta.decorations }
          const decorations = tr.docChanged ? prev.decorations.map(tr.mapping, tr.doc) : prev.decorations
          return { input: meta?.input ?? prev.input, decorations }
        }
      },
      props: {
        decorations: state => meetingsCommentsKey.getState(state)?.decorations,
        handleDOMEvents: {
          click(view, event) {
            if (!(event.target as HTMLElement | null)?.closest('.meetings-comment')) return false
            const pos = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos
            if (pos === undefined) return false
            const found = meetingsCommentsKey.getState(view.state)?.decorations
              .find(pos, pos, spec => spec.commentId !== DRAFT_ID)
              .sort((a, b) => (a.to - a.from) - (b.to - b.from))[0]
            if (found) onActivate?.(found.spec.commentId as string)
            // The click still places the caret, so the text stays editable.
            return false
          }
        }
      },
      // Positions come from the Yjs doc, which catches up with a local edit
      // only after the edit is applied, so they are worked out a frame later.
      view(view) {
        onView?.(view)
        let frame = 0
        const schedule = () => {
          if (frame) return
          frame = requestAnimationFrame(() => {
            frame = 0
            if (!view.isDestroyed) recompute(view)
          })
        }
        schedule()
        return {
          update(v, prevState) {
            if (v.state.doc !== prevState.doc
              || meetingsCommentsKey.getState(v.state)?.input !== meetingsCommentsKey.getState(prevState)?.input) {
              schedule()
            }
          },
          destroy() {
            if (frame) cancelAnimationFrame(frame)
            onView?.(null)
          }
        }
      }
    })]
  }
})
