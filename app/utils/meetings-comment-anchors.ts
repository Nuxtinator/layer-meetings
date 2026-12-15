// Where a comment sits in the shared notes: two Yjs relative positions, stored
// as base64 text next to the notes rather than in them. They follow the text
// through everyone's edits; once that text is deleted, or its block is
// rewritten from Markdown, they no longer resolve and the comment's text is
// "removed". Used by the editor (to draw highlights) and the server (to anchor
// a comment the MCP makes on a quote, and to say which anchors are lost).
import * as Y from 'yjs'
import { fromBase64, toBase64 } from 'lib0/buffer'

export interface MeetingsCommentAnchor {
  start: string
  end: string
  quote: string
}

export const MEETINGS_MAX_QUOTE_CHARS = 500

export function encodeMeetingsAnchorPos(pos: Y.RelativePosition): string {
  return toBase64(Y.encodeRelativePosition(pos))
}

/** The live position of one stored anchor end, or null when its text is gone. */
export function resolveMeetingsAnchorPos(doc: Y.Doc, value: string): Y.AbsolutePosition | null {
  let abs: Y.AbsolutePosition | null
  try {
    abs = Y.createAbsolutePositionFromRelativePosition(Y.decodeRelativePosition(fromBase64(value)), doc)
  } catch {
    return null
  }
  if (!abs) return null
  // A position inside a deleted block still decodes; it no longer points anywhere real.
  let item = abs.type._item
  while (item) {
    if (item.deleted) return null
    item = (item.parent as Y.AbstractType<unknown> | null)?._item ?? null
  }
  return abs
}

/** Whether the text a comment was made on is gone from the notes. */
export function meetingsAnchorLost(doc: Y.Doc, start: string, end: string): boolean {
  const a = resolveMeetingsAnchorPos(doc, start)
  const b = resolveMeetingsAnchorPos(doc, end)
  if (!a || !b) return true
  return a.type === b.type && a.index >= b.index
}

function plainText(text: Y.XmlText): string {
  return (text.toDelta() as { insert: unknown }[])
    .map(op => typeof op.insert === 'string' ? op.insert : '￼')
    .join('')
}

/**
 * Anchors a comment on the one place `quote` appears in the notes' text,
 * within a single paragraph, heading or list item, as the editor would for
 * that selection. Returns why not when it appears nowhere or more than once.
 */
export function meetingsAnchorForQuote(fragment: Y.XmlFragment, quote: string): MeetingsCommentAnchor | { error: string } {
  const matches: { text: Y.XmlText, index: number }[] = []
  for (const node of fragment.createTreeWalker(n => n instanceof Y.XmlText)) {
    const text = node as unknown as Y.XmlText
    const value = plainText(text)
    let at = value.indexOf(quote)
    while (at !== -1 && matches.length < 2) {
      matches.push({ text, index: at })
      at = value.indexOf(quote, at + quote.length)
    }
    if (matches.length > 1) break
  }
  if (matches.length === 0) {
    return { error: 'The quote isn\'t in the notes. Quote the text exactly as it reads, without Markdown formatting, from within one paragraph, heading or list item.' }
  }
  if (matches.length > 1) {
    return { error: 'The quote appears more than once in the notes. Quote more of the text around it so it matches one place.' }
  }
  const { text, index } = matches[0]!
  return {
    start: encodeMeetingsAnchorPos(Y.createRelativePositionFromTypeIndex(text, index, -1)),
    end: encodeMeetingsAnchorPos(Y.createRelativePositionFromTypeIndex(text, index + quote.length, -1)),
    quote
  }
}
