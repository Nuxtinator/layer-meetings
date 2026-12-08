// What the notes editor adds to Nuxt UI's UEditor, matching the server's
// Markdown schema: checklists, tables and text colors. The live notes and
// their version history both read with it.
import type { EditorCustomHandlers } from '@nuxt/ui'
import type { Editor } from '@tiptap/vue-3'
import { TaskItem, TaskList } from '@tiptap/extension-list'
import { TableKit } from '@tiptap/extension-table'
import { RECORDS_COLOR_MARKS } from '#records/editor'

export const meetingsNotesExtensions = () => [
  TaskList,
  TaskItem.configure({ nested: true }),
  TableKit,
  ...RECORDS_COLOR_MARKS
]

const inTable = (editor: Editor) => editor.isActive('table')
const tableCommand = (run: (chain: ReturnType<Editor['chain']>) => ReturnType<Editor['chain']>) => ({
  canExecute: inTable,
  execute: (editor: Editor) => run(editor.chain().focus()),
  isActive: () => false
})

/** Toolbar and "/" menu kinds for inserting and editing tables. */
export const meetingsTableHandlers: EditorCustomHandlers = {
  table: {
    canExecute: (editor: Editor) => !inTable(editor),
    execute: (editor: Editor) => editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }),
    isActive: inTable
  },
  tableRowAbove: tableCommand(c => c.addRowBefore()),
  tableRowBelow: tableCommand(c => c.addRowAfter()),
  tableColumnLeft: tableCommand(c => c.addColumnBefore()),
  tableColumnRight: tableCommand(c => c.addColumnAfter()),
  tableDeleteRow: tableCommand(c => c.deleteRow()),
  tableDeleteColumn: tableCommand(c => c.deleteColumn()),
  tableDelete: tableCommand(c => c.deleteTable())
}
