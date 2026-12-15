<script setup lang="ts">
// The meeting's shared notes, edited live by everyone who can edit the
// meeting, with each other's cursors. Others who can see the meeting watch
// it update read-only. The editor matches a card's description: checklists,
// "@" to mention someone (they're told when the notes save) and "#" to link
// a card, from the toolbar or the "/" menu. Notes can also hold tables, edited
// from a toolbar that shows while the cursor is in one. Headings fold like
// Google Docs' collapsible headings; what each person folds stays in their own browser.
// Selected text can be commented on from a button beside the selection (or
// Mod-Alt-M); comments stay out of the notes and show as highlights.
import type { EditorSuggestionMenuItem, EditorToolbarItem } from '@nuxt/ui'
import { Extension } from '@tiptap/core'
import Collaboration from '@tiptap/extension-collaboration'
import { yCursorPlugin } from '@tiptap/y-tiptap'
import type { EditorView } from '@tiptap/pm/view'
import { TextSelection } from '@tiptap/pm/state'
import type { MeetingsNotesLinkTarget } from './NotesLinkPopover.vue'
import { useMeetingsDocument } from '../../composables/useMeetingsDocument'
import { MeetingsFold, setAllMeetingsFolds } from '../../utils/meetings-fold'
import { meetingsNotesExtensions, meetingsTableHandlers } from '../../utils/meetings-notes-editor'
import { useMeetingsComments } from '../../composables/useMeetingsComments'
import {
  MeetingsComments,
  meetingsSelectionAnchor,
  setMeetingsCommentsInput,
  showMeetingsCommentText,
  type MeetingsCommentsInput
} from '../../utils/meetings-comments-editor'

const props = defineProps<{
  meetingId: string
}>()

const comments = useMeetingsComments()

const { doc, awareness, status, synced, canEdit, ready, peers, queueSnapshot } = useMeetingsDocument(props.meetingId, {
  onComments: () => comments?.refresh()
})

const historyOpen = ref(false)

const { openHref, recordSearch, peopleSearch, handlers: chipHandlers } = useRecordsRichTextChips({ readonly: () => !canEdit.value })
const handlers = { ...chipHandlers, ...meetingsTableHandlers }

// Folding is this person's view of the notes, never an edit to them.
const foldView = shallowRef<EditorView | null>(null)
const folds = ref({ foldable: 0, folded: 0, outlined: false })
// Once the notes are folded to their outline the button opens everything.
const allFolded = computed(() => folds.value.folded > 0 && folds.value.outlined)
function toggleAllFolds() {
  if (foldView.value) setAllMeetingsFolds(foldView.value, !allFolded.value)
}

const extensions = [
  ...meetingsNotesExtensions(),
  Collaboration.configure({ document: doc }),
  Extension.create({
    name: 'meetingsCursors',
    addProseMirrorPlugins: () => [yCursorPlugin(awareness)]
  }),
  MeetingsFold.configure({
    storageKey: `meetings-notes-folded:${props.meetingId}`,
    onChange: (info) => { folds.value = info },
    onView: (view) => { foldView.value = view }
  }),
  MeetingsComments.configure({
    // Until the notes are in sync their text isn't all here yet, so nothing counts as removed.
    onPositions: (positions) => {
      if (comments) comments.positions.value = synced.value ? positions : null
      if (comments?.pendingText.value && synced.value && positions.get(comments.pendingText.value) === null) comments.pendingText.value = null
      showPendingText()
    },
    onActivate: id => comments?.show(id),
    onComment: () => startComment(),
    onView: (view) => { commentsView.value = view }
  })
]

const commentsView = shallowRef<EditorView | null>(null)

const commentsInput = computed<MeetingsCommentsInput>(() => ({
  threads: (comments?.openThreads.value ?? []).flatMap(t => t.anchor ? [{ id: t.id, ...t.anchor }] : []),
  activeId: comments?.activeId.value ?? null,
  draft: comments?.draft.value?.anchor ?? null
}))

// Positions found before the notes are in sync don't count, so syncing works them out again.
watch([commentsInput, commentsView, synced], ([input, view]) => {
  if (view) setMeetingsCommentsInput(view, { ...input })
}, { immediate: true })

// A thread's text is shown once the notes have it, which on a page just
// opened from a notification is after they mount and sync.
function showPendingText() {
  const id = comments?.pendingText.value
  if (id && commentsView.value && synced.value && showMeetingsCommentText(commentsView.value, id)) comments!.pendingText.value = null
}
watch(() => comments?.pendingText.value, showPendingText, { immediate: true })

onBeforeUnmount(() => {
  if (comments) comments.positions.value = null
})

// The selection collapses to its end, so the Comment button goes; the text keeps a highlight while the comment is written.
function startComment() {
  const view = commentsView.value
  const anchor = view ? meetingsSelectionAnchor(view.state) : null
  if (!view || !anchor) return
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, view.state.selection.to)))
  comments?.startDraft(anchor)
}

const commentToolbarItems = [[{ slot: 'comment' }]] as EditorToolbarItem[][]
const showCommentButton = ({ view, state }: { view: EditorView, state: EditorView['state'] }) =>
  !!comments && (view.hasFocus() || !view.editable) && !!meetingsSelectionAnchor(state)

// A click on a "#" chip or a link shows what it points at in a small card
// with Open, as Google Docs does (in view-only notes too); Cmd/Ctrl-click
// opens it in a new tab straight away. Read from the clicked element, so it
// doesn't depend on where the editor places the cursor.
const typePath = useRecordsTypePath()
const linkTarget = shallowRef<MeetingsNotesLinkTarget | null>(null)
const editorProps = {
  handleDOMEvents: {
    click(_view: unknown, event: MouseEvent) {
      const el = event.target as HTMLElement | null
      const chip = el?.closest<HTMLElement>('[data-type="mention"][data-mention-suggestion-char="#"]')
      const anchor = chip ? null : el?.closest<HTMLAnchorElement>('a[href]')
      if (!chip && !anchor) return false
      event.preventDefault()
      if (event.metaKey || event.ctrlKey) {
        linkTarget.value = null
        const [typeKey, id] = chip?.dataset.id?.split('/') ?? []
        openHref(chip ? `/records/${typeKey}/${id}` : anchor!.getAttribute('href')!, event)
        return true
      }
      if (chip) {
        const [typeKey, id] = chip.dataset.id?.split('/') ?? []
        if (!typeKey || !id) return false
        linkTarget.value = { el: chip, kind: 'record', href: typePath(typeKey, id), label: chip.dataset.label || chip.textContent?.replace(/^#/, '') || '', typeKey }
      } else {
        const href = anchor!.getAttribute('href')!
        linkTarget.value = { el: anchor!, kind: 'link', href, label: anchor!.textContent?.trim() || href }
      }
      return true
    },
    keydown() {
      linkTarget.value = null
      return false
    }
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
    class="flex flex-col h-[calc(100dvh-10rem)] lg:h-full min-h-96"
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
        <UTooltip
          v-if="ready && folds.foldable"
          :text="allFolded ? 'Expand all sections' : 'Collapse all sections'"
        >
          <UButton
            :icon="allFolded ? 'i-lucide-chevrons-up-down' : 'i-lucide-chevrons-down-up'"
            variant="ghost"
            color="neutral"
            size="xs"
            :aria-label="allFolded ? 'Expand all sections' : 'Collapse all sections'"
            @click="toggleAllFolds"
          />
        </UTooltip>
        <UTooltip
          v-if="comments"
          text="Comments"
        >
          <UButton
            icon="i-lucide-message-square-text"
            :label="comments.count.value ? String(comments.count.value) : undefined"
            :variant="comments.open.value ? 'soft' : 'ghost'"
            color="neutral"
            size="xs"
            :aria-label="comments.count.value ? `Comments, ${comments.count.value} open` : 'Comments'"
            :aria-pressed="comments.open.value"
            @click="comments.open.value ? (comments.open.value = false) : comments.show()"
          />
        </UTooltip>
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
        <InfoTip text="Everyone who can edit this meeting writes here together and sees each other's changes as they type. Click the arrow beside a heading to fold what's under it; that only changes what you see. Select text to comment on it; comments stay out of the notes. Earlier versions are in the version history." />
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
      :ui="{ content: 'min-h-0 overflow-y-auto', base: 'pl-7 pr-4 py-3 sm:pl-8 sm:pr-6 min-h-full' }"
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
      <UEditorToolbar
        v-if="comments"
        :editor="editor"
        :items="commentToolbarItems"
        layout="bubble"
        plugin-key="commentMenu"
        :should-show="showCommentButton"
      >
        <template #comment>
          <UButton
            icon="i-lucide-message-square-plus"
            label="Comment"
            color="neutral"
            variant="ghost"
            size="sm"
            @mousedown.prevent
            @click="startComment"
          />
        </template>
      </UEditorToolbar>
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

    <MeetingsNotesLinkPopover
      :target="linkTarget"
      @close="linkTarget = null"
    />

    <MeetingsNotesHistory
      v-model:open="historyOpen"
      :meeting-id="meetingId"
      :can-edit="canEdit"
    />
  </UCard>
</template>

<style>
.meetings-team-notes .meetings-comment {
  background-color: rgb(245 158 11 / 0.16);
  border-bottom: 2px solid rgb(245 158 11 / 0.65);
}
.meetings-team-notes .meetings-comment.is-active {
  background-color: rgb(245 158 11 / 0.38);
  border-bottom-color: rgb(217 119 6);
}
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
.meetings-team-notes .meetings-fold-heading {
  position: relative;
}
.meetings-team-notes .meetings-fold-toggle {
  position: absolute;
  left: -1.5rem;
  top: 50%;
  transform: translateY(-50%);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 1.25rem;
  height: 1.25rem;
  border-radius: 0.25rem;
  color: var(--ui-text-muted);
  opacity: 0;
  cursor: pointer;
  transition: opacity 0.1s, background-color 0.1s;
}
.meetings-team-notes .meetings-fold-toggle svg {
  transition: transform 0.15s;
}
.meetings-team-notes .meetings-fold-heading:hover .meetings-fold-toggle,
.meetings-team-notes .meetings-fold-toggle:focus-visible,
.meetings-team-notes .is-folded .meetings-fold-toggle {
  opacity: 1;
}
.meetings-team-notes .meetings-fold-toggle:hover {
  background-color: var(--ui-bg-elevated);
  color: var(--ui-text);
}
.meetings-team-notes .is-folded .meetings-fold-toggle svg {
  transform: rotate(-90deg);
}
@media (hover: none) {
  .meetings-team-notes .meetings-fold-toggle {
    opacity: 1;
  }
}
.meetings-team-notes .meetings-folded {
  display: none;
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
