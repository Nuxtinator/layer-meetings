<script setup lang="ts">
// The meeting's shared notes, edited live by everyone who can edit the
// meeting, with each other's cursors. Others who can see the meeting watch
// it update read-only. The editor matches a card's description: checklists,
// "@" to mention someone (they're told when the notes save) and "#" to link
// a card, from the toolbar or the "/" menu. Notes can also hold tables, edited
// from a toolbar that shows while the cursor is in one.
import type { EditorSuggestionMenuItem, EditorToolbarItem } from '@nuxt/ui'
import { Extension } from '@tiptap/core'
import Collaboration from '@tiptap/extension-collaboration'
import { yCursorPlugin } from '@tiptap/y-tiptap'
import { useMeetingsDocument } from '../../composables/useMeetingsDocument'
import { meetingsNotesExtensions, meetingsTableHandlers } from '../../utils/meetings-notes-editor'

const props = defineProps<{
  meetingId: string
}>()

const { doc, awareness, status, synced, canEdit, ready, peers, queueSnapshot } = useMeetingsDocument(props.meetingId)

const historyOpen = ref(false)

const { openHref, openChip, recordSearch, peopleSearch, handlers: chipHandlers } = useRecordsRichTextChips({ readonly: () => !canEdit.value })
const handlers = { ...chipHandlers, ...meetingsTableHandlers }

const extensions = [
  ...meetingsNotesExtensions(),
  Collaboration.configure({ document: doc }),
  Extension.create({
    name: 'meetingsCursors',
    addProseMirrorPlugins: () => [yCursorPlugin(awareness)]
  })
]

// Links and "#" chips open on click, in view-only notes too.
const editorProps = {
  handleClickOn(_view: unknown, _pos: number, node: { type: { name: string }, attrs: Record<string, unknown> }, _nodePos: number, event: MouseEvent) {
    return openChip(node, event)
  },
  handleClick(_view: unknown, _pos: number, event: MouseEvent) {
    const href = (event.target as HTMLElement | null)?.closest('a')?.getAttribute('href')
    if (!href) return false
    event.preventDefault()
    openHref(href, event)
    return true
  }
}

const slashItems = [
  [
    { type: 'label', label: 'Text' },
    { kind: 'heading', level: 1, label: 'Heading 1', icon: 'i-lucide-heading-1' },
    { kind: 'heading', level: 2, label: 'Heading 2', icon: 'i-lucide-heading-2' },
    { kind: 'heading', level: 3, label: 'Heading 3', icon: 'i-lucide-heading-3' },
    { kind: 'blockquote', label: 'Quote', icon: 'i-lucide-text-quote' },
    { kind: 'codeBlock', label: 'Code block', icon: 'i-lucide-square-code' },
    { kind: 'table', label: 'Table', icon: 'i-lucide-table' },
    { kind: 'horizontalRule', label: 'Divider', icon: 'i-lucide-minus' }
  ],
  [
    { type: 'label', label: 'Lists' },
    { kind: 'bulletList', label: 'Bulleted list', icon: 'i-lucide-list' },
    { kind: 'orderedList', label: 'Numbered list', icon: 'i-lucide-list-ordered' },
    { kind: 'taskList', label: 'Checklist', icon: 'i-lucide-list-checks' }
  ],
  [
    { type: 'label', label: 'Insert' },
    { kind: 'personMention', label: 'Mention someone', icon: 'i-lucide-at-sign' },
    { kind: 'recordLink', label: 'Link a card', icon: 'i-lucide-hash' }
  ]
] as EditorSuggestionMenuItem[][]

const tip = (text: string) => ({ 'tooltip': { text }, 'aria-label': text })
const toolbarItems = [
  [
    { kind: 'heading', level: 1, icon: 'i-lucide-heading-1', ...tip('Heading 1') },
    { kind: 'heading', level: 2, icon: 'i-lucide-heading-2', ...tip('Heading 2') },
    { kind: 'heading', level: 3, icon: 'i-lucide-heading-3', ...tip('Heading 3') }
  ],
  [
    { kind: 'mark', mark: 'bold', icon: 'i-lucide-bold', ...tip('Bold') },
    { kind: 'mark', mark: 'italic', icon: 'i-lucide-italic', ...tip('Italic') },
    { kind: 'mark', mark: 'strike', icon: 'i-lucide-strikethrough', ...tip('Strikethrough') },
    { kind: 'mark', mark: 'code', icon: 'i-lucide-code', ...tip('Code') },
    { slot: 'color' }
  ],
  [
    { kind: 'bulletList', icon: 'i-lucide-list', ...tip('Bulleted list') },
    { kind: 'orderedList', icon: 'i-lucide-list-ordered', ...tip('Numbered list') },
    { kind: 'taskList', icon: 'i-lucide-list-checks', ...tip('Checklist') },
    { kind: 'blockquote', icon: 'i-lucide-text-quote', ...tip('Quote') },
    { kind: 'table', icon: 'i-lucide-table', ...tip('Table') }
  ],
  [
    { slot: 'link' },
    { kind: 'personMention', icon: 'i-lucide-at-sign', ...tip('Mention someone (@)') },
    { kind: 'recordLink', icon: 'i-lucide-hash', ...tip('Link a card (#)') }
  ]
] as EditorToolbarItem[][]

const tableToolbarItems = [
  [
    { kind: 'tableRowAbove', icon: 'i-lucide-between-horizontal-end', ...tip('Add row above') },
    { kind: 'tableRowBelow', icon: 'i-lucide-between-horizontal-start', ...tip('Add row below') },
    { kind: 'tableColumnLeft', icon: 'i-lucide-between-vertical-end', ...tip('Add column left') },
    { kind: 'tableColumnRight', icon: 'i-lucide-between-vertical-start', ...tip('Add column right') }
  ],
  [
    { kind: 'tableDeleteRow', icon: 'i-lucide-rows-3', color: 'error', ...tip('Delete row') },
    { kind: 'tableDeleteColumn', icon: 'i-lucide-columns-3', color: 'error', ...tip('Delete column') },
    { kind: 'tableDelete', icon: 'i-lucide-trash-2', color: 'error', ...tip('Delete table') }
  ]
] as EditorToolbarItem[][]
const showTableToolbar = ({ editor }: { editor: { isEditable: boolean, isActive: (name: string) => boolean } }) =>
  editor.isEditable && editor.isActive('table')

// The table toolbar sits above the whole table rather than over the cell being edited.
function tableAnchor(editor: { view: { domAtPos: (pos: number) => { node: Node } }, state: { selection: { from: number } } }) {
  const { node } = editor.view.domAtPos(editor.state.selection.from)
  const table = (node instanceof Element ? node : node.parentElement)?.closest('table')
  return table ? { getBoundingClientRect: () => table.getBoundingClientRect(), getClientRects: () => table.getClientRects() } : null
}

const statusLabel = computed(() => {
  if (status.value === 'connected') return synced.value ? 'Live' : 'Syncing…'
  if (status.value === 'connecting') return 'Connecting…'
  return 'Offline — reconnecting'
})

const statusColor = computed(() => status.value === 'connected' && synced.value ? 'bg-(--ui-success)' : status.value === 'offline' ? 'bg-(--ui-error)' : 'bg-(--ui-warning)')

function onMarkdown(value: unknown) {
  if (typeof value === 'string') queueSnapshot(value)
}
</script>

<template>
  <UCard
    class="flex flex-col h-[calc(100dvh-18rem)] lg:h-[calc(100dvh-57px-2rem)] min-h-96"
    :ui="{ body: 'p-0 sm:p-0 flex-1 min-h-0 flex flex-col' }"
  >
    <template #header>
      <div class="flex items-center gap-3 flex-wrap">
        <h2 class="font-semibold flex-1">
          Meeting notes
        </h2>
        <div
          v-if="peers.length"
          class="flex -space-x-1.5"
        >
          <UTooltip
            v-for="p in peers"
            :key="p.clientId"
            :text="`${p.name} is here`"
          >
            <UAvatar
              v-bind="userAvatarProps({ id: p.id, name: p.name, image: p.avatar })"
              size="2xs"
              class="ring-2 ring-(--ui-bg)"
            />
          </UTooltip>
        </div>
        <span class="inline-flex items-center gap-1.5 text-xs text-(--ui-text-muted)">
          <span
            class="size-1.5 rounded-full"
            :class="statusColor"
            aria-hidden="true"
          />
          {{ statusLabel }}
        </span>
        <UBadge
          v-if="ready && !canEdit"
          color="neutral"
          variant="subtle"
          size="sm"
        >
          View only
        </UBadge>
        <UTooltip text="Version history">
          <UButton
            icon="i-lucide-history"
            variant="ghost"
            color="neutral"
            size="xs"
            aria-label="Version history"
            @click="historyOpen = true"
          />
        </UTooltip>
        <InfoTip text="Everyone who can edit this meeting writes here together and sees each other's changes as they type. Earlier versions are in the version history." />
      </div>
    </template>

    <div
      v-if="!ready"
      class="px-6 py-10 text-center text-sm text-(--ui-text-muted)"
    >
      Connecting…
    </div>
    <UEditor
      v-else
      v-slot="{ editor }"
      content-type="markdown"
      :starter-kit="{ undoRedo: false }"
      :extensions="extensions"
      :editable="canEdit"
      :image="false"
      :handlers="handlers"
      :editor-props="editorProps"
      placeholder="Shared notes for everyone in the meeting, or type / for headings, lists and more…"
      class="flex-1 min-h-0 flex flex-col meetings-team-notes meetings-notes-body records-rich-text"
      :ui="{ content: 'min-h-0 overflow-y-auto', base: 'px-4 py-3 sm:px-6 min-h-full' }"
      @update:model-value="onMarkdown"
    >
      <UEditorToolbar
        v-if="canEdit"
        :editor="editor"
        :items="toolbarItems"
        class="shrink-0 border-b border-(--ui-border) px-2 py-1 overflow-x-auto"
      >
        <template #link>
          <RecordsFieldsRichTextLinkPopover :editor="editor" />
        </template>
        <template #color>
          <RecordsFieldsRichTextColorPopover :editor="editor" />
        </template>
      </UEditorToolbar>
      <UEditorToolbar
        v-if="canEdit"
        :editor="editor"
        :items="tableToolbarItems"
        layout="bubble"
        plugin-key="tableMenu"
        :should-show="showTableToolbar"
        :get-referenced-virtual-element="() => tableAnchor(editor)"
      />
      <template v-if="canEdit">
        <UEditorSuggestionMenu
          :editor="editor"
          :items="slashItems"
          plugin-key="insertMenu"
        />
        <UEditorMentionMenu
          v-model:search-term="peopleSearch.term.value"
          :editor="editor"
          :items="peopleSearch.items.value"
          char="@"
          plugin-key="personMentionMenu"
          ignore-filter
        />
        <UEditorMentionMenu
          v-model:search-term="recordSearch.term.value"
          :editor="editor"
          :items="recordSearch.items.value"
          char="#"
          plugin-key="recordLinkMenu"
          ignore-filter
        />
      </template>
    </UEditor>

    <MeetingsNotesHistory
      v-model:open="historyOpen"
      :meeting-id="meetingId"
      :can-edit="canEdit"
    />
  </UCard>
</template>

<style>
.meetings-notes-body .tableWrapper {
  overflow-x: auto;
}
.meetings-notes-body table {
  border-collapse: collapse;
  table-layout: fixed;
  width: 100%;
}
.meetings-notes-body :is(th, td) {
  border: 1px solid var(--ui-border-accented);
  padding: 0.375rem 0.625rem;
  vertical-align: top;
  position: relative;
}
.meetings-notes-body th {
  background: var(--ui-bg-elevated);
  font-weight: 600;
  text-align: start;
}
.meetings-notes-body :is(th, td) > * {
  margin: 0;
}
.meetings-notes-body .selectedCell::after {
  content: '';
  position: absolute;
  inset: 0;
  background: color-mix(in oklab, var(--ui-primary) 15%, transparent);
  pointer-events: none;
}
.meetings-team-notes .ProseMirror-yjs-cursor {
  position: relative;
  margin-left: -1px;
  margin-right: -1px;
  border-left: 1px solid;
  border-right: 1px solid;
  word-break: normal;
  pointer-events: none;
}
.meetings-team-notes .ProseMirror-yjs-cursor > div {
  position: absolute;
  top: -1.4em;
  left: -1px;
  font-size: 0.7rem;
  font-weight: 600;
  line-height: normal;
  white-space: nowrap;
  color: #fff;
  padding: 0.05rem 0.3rem;
  border-radius: 3px 3px 3px 0;
  user-select: none;
}
</style>
