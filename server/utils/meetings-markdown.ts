// Converts between Markdown and a meeting's shared-notes Yjs fragment with the
// same Tiptap schema the notes editor (Nuxt UI's UEditor) builds, so text
// written on the server opens in the editor as if it had been typed there.
import { getSchema, type JSONContent } from '@tiptap/core'
import type { Schema } from '@tiptap/pm/model'
import StarterKit from '@tiptap/starter-kit'
import Code from '@tiptap/extension-code'
import { TaskItem, TaskList } from '@tiptap/extension-list'
import Mention from '@tiptap/extension-mention'
import { MarkdownManager } from '@tiptap/markdown'
import { prosemirrorJSONToYXmlFragment, yXmlFragmentToProseMirrorRootNode } from '@tiptap/y-tiptap'
import type * as Y from 'yjs'
import { RECORDS_COLOR_MARKS } from '#records/editor'

// The Collaboration extension's default field, which the notes editor binds to.
export const MEETINGS_DOC_FIELD = 'default'

let editorKit: { schema: Schema, markdown: MarkdownManager } | null = null

function kit() {
  if (!editorKit) {
    const extensions = [
      StarterKit.configure({ undoRedo: false, code: false }),
      Code.extend({ excludes: 'code' }),
      // Checklists, people ("@") and record links ("#"), as the editor has them.
      TaskList,
      TaskItem.configure({ nested: true }),
      Mention,
      ...RECORDS_COLOR_MARKS
    ]
    editorKit = {
      schema: getSchema(extensions),
      markdown: new MarkdownManager({ extensions, markedOptions: { gfm: true } })
    }
  }
  return editorKit
}

export function meetingsMarkdownToBlocks(markdown: string): JSONContent[] {
  return kit().markdown.parse(markdown).content ?? []
}

export function meetingsFragmentBlocks(fragment: Y.XmlFragment): JSONContent[] {
  return (yXmlFragmentToProseMirrorRootNode(fragment, kit().schema).toJSON() as JSONContent).content ?? []
}

export function meetingsFragmentToMarkdown(fragment: Y.XmlFragment): string {
  return kit().markdown.serialize({ type: 'doc', content: meetingsFragmentBlocks(fragment) })
}

// Rewrites the fragment to hold exactly `blocks`. Yjs diffs against what is
// there, so blocks that are unchanged keep their identity for live editors.
export function setMeetingsFragmentBlocks(fragment: Y.XmlFragment, blocks: JSONContent[]): void {
  const content = blocks.length > 0 ? blocks : [{ type: 'paragraph' }]
  prosemirrorJSONToYXmlFragment(kit().schema, { type: 'doc', content }, fragment)
}

// --- sections ---------------------------------------------------------------

function blockText(block: JSONContent): string {
  if (typeof block.text === 'string') return block.text
  return (block.content ?? []).map(blockText).join('')
}

const normalizeHeading = (text: string) => text.replace(/^#+\s*/, '').replace(/\s+/g, ' ').trim().toLowerCase()

/** The notes' headings in order, for an error that names the choices. */
export function meetingsHeadings(blocks: JSONContent[]): string[] {
  return blocks.filter(b => b.type === 'heading').map(b => `${'#'.repeat(Number(b.attrs?.level ?? 1))} ${blockText(b)}`)
}

export interface MeetingsSectionEdit {
  blocks: JSONContent[]
  /** The heading as the notes have it, e.g. "## Deliverables". */
  heading: string
  /** How many blocks the section held before and after. */
  removed: number
  added: number
}

/**
 * Replaces what sits under one heading (up to the next heading of the same
 * or a higher level) with `replacement`, leaving the heading and the rest of
 * the notes as they are. `heading` matches the heading's text, ignoring case,
 * leading #s and extra spaces; replacement text that starts with that same
 * heading replaces what is under it. Throws when no heading or more than one
 * matches, naming the notes' headings.
 */
export function replaceMeetingsSection(blocks: JSONContent[], heading: string, replacement: JSONContent[]): MeetingsSectionEdit {
  const want = normalizeHeading(heading)
  const matches = blocks
    .map((b, i) => ({ b, i }))
    .filter(({ b }) => b.type === 'heading' && normalizeHeading(blockText(b)) === want)
  const list = meetingsHeadings(blocks)
  if (matches.length === 0) {
    throw new MeetingsSectionError(list.length
      ? `No heading "${heading}" in the notes. Headings: ${list.join(' | ')}`
      : `No heading "${heading}": the notes have no headings.`)
  }
  if (matches.length > 1) {
    throw new MeetingsSectionError(`${matches.length} headings read "${heading}"; rename one so it can be found. Headings: ${list.join(' | ')}`)
  }
  const { b: found, i: start } = matches[0]!
  const level = Number(found.attrs?.level ?? 1)
  let end = start + 1
  while (end < blocks.length) {
    const b = blocks[end]!
    if (b.type === 'heading' && Number(b.attrs?.level ?? 1) <= level) break
    end++
  }
  // Text that starts with the section's own heading replaces the body under it.
  const first = replacement[0]
  const body = first?.type === 'heading' && Number(first.attrs?.level ?? 1) === level && normalizeHeading(blockText(first)) === want
    ? replacement.slice(1)
    : replacement
  return {
    blocks: [...blocks.slice(0, start + 1), ...body, ...blocks.slice(end)],
    heading: `${'#'.repeat(level)} ${blockText(found)}`,
    removed: end - start - 1,
    added: body.length
  }
}

/** A section edit the notes can't take; the message says why, for the caller. */
export class MeetingsSectionError extends Error {}
