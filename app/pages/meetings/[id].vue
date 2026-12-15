<script setup lang="ts">
// One meeting, laid out for running it from the notes: the page fits the
// window, with a one-line header, the notes / transcript / files tabs taking
// most of it, and participants, tasks and my notes beside them. Only the tab
// content and the side panel scroll. The side panel switches to the notes'
// comments when they are opened; `?comment=<thread id>` opens one thread.
import type { MeetingDetail, MeetingsUser } from '../../utils/meetings-types'
import { MEETINGS_MAX_SUMMARY_CHARS, formatMeetingDay, fromLocalInput, toLocalInput } from '../../utils/meetings-format'
import { useMeetingsAiAvailable, useMeetingsApi } from '../../composables/useMeetingsApi'
import { provideMeetingsComments } from '../../composables/useMeetingsComments'

definePageMeta({
  middleware: 'auth'
})

const route = useRoute()
const router = useRouter()
const api = useMeetingsApi()

const meetingId = computed(() => route.params.id as string)
const meeting = ref<MeetingDetail | null>(null)
const users = ref<MeetingsUser[]>([])
const loading = ref(true)
const notFound = ref(false)

const summaryAi = useMeetingsAiAvailable('meetings.summary')
const summaryLineAi = useMeetingsAiAvailable('meetings.summary_line')
const tasksAi = useMeetingsAiAvailable('meetings.todos')

async function loadMeeting() {
  try {
    const res = await $fetch<{ meeting: MeetingDetail }>(`/api/meetings/meetings/${meetingId.value}`)
    meeting.value = res.meeting
  } catch (e) {
    const status = (e as { statusCode?: number }).statusCode
    if (status === 404) notFound.value = true
    else api.call(() => Promise.reject(e))
  }
}

async function loadAll() {
  loading.value = true
  const [, u] = await Promise.all([
    loadMeeting(),
    api.call(() => $fetch<{ users: MeetingsUser[] }>('/api/meetings/users'))
  ])
  if (u) users.value = u.users
  loading.value = false
}

onMounted(loadAll)

// The selected tab lives in the query so a link can open a tab directly.
const tabs = computed(() => [
  { label: 'Notes', value: 'notes', icon: 'i-lucide-notebook-pen' },
  { label: 'Transcript', value: 'transcript', icon: 'i-lucide-file-text' },
  { label: 'Files', value: 'files', icon: 'i-lucide-paperclip', badge: meeting.value?.attachments.length || undefined }
])
const tab = computed({
  get: () => (['notes', 'transcript', 'files'].includes(route.query.tab as string) ? route.query.tab as string : 'notes'),
  set: (v: string) => { router.replace({ query: { ...route.query, tab: v === 'notes' ? undefined : v } }) }
})

// The summary shows on one line. Clicking it opens the whole of it for editing,
// or, for those who can't edit, just shows the whole of it.
const summaryExpanded = ref(false)

// Below lg, participants, tasks and my notes open from a header button instead of sitting under the notes.
const sidePanelOpen = ref(false)

const comments = provideMeetingsComments(() => meetingId.value)
onMounted(() => comments.refresh())
watch(comments.panelRequest, () => {
  sidePanelOpen.value = true
})

function openTasksAndPeople() {
  comments.open.value = false
  sidePanelOpen.value = true
}

// A notification about a comment links here with ?comment=<thread id>; it
// opens on the notes tab with that thread.
watch([() => route.query.comment, meeting], ([id, m]) => {
  if (typeof id !== 'string' || !m) return
  comments.show(id, { showText: true })
  const query = { ...route.query }
  delete query.comment
  delete query.tab
  router.replace({ query })
}, { immediate: true })

function caretToEnd(e: FocusEvent) {
  const el = e.target as HTMLTextAreaElement
  el.setSelectionRange(el.value.length, el.value.length)
}

// Title, summary and date edit in place: click to edit, Enter or leaving the
// field saves, Escape cancels.
const editing = ref<'title' | 'summary' | 'date' | null>(null)
const draftTitle = ref('')
const draftSummary = ref('')
const draftDate = ref('')
const savingField = ref(false)

function startEditing(field: 'title' | 'summary' | 'date') {
  const m = meeting.value
  if (!m?.can_edit) return
  draftTitle.value = m.title
  draftSummary.value = m.summary ?? ''
  draftDate.value = toLocalInput(m.starts_at)
  editing.value = field
}

async function saveField() {
  const m = meeting.value
  const field = editing.value
  if (!m || !field || savingField.value) return
  const title = draftTitle.value.trim()
  const summary = draftSummary.value.replace(/\s+/g, ' ').trim()
  if (field === 'title' && (!title || title === m.title)) {
    editing.value = null
    return
  }
  if (field === 'summary' && summary === (m.summary ?? '')) {
    editing.value = null
    return
  }
  if (field === 'date' && (!draftDate.value || draftDate.value === toLocalInput(m.starts_at))) {
    editing.value = null
    return
  }
  const body: Partial<Pick<MeetingDetail, 'title' | 'summary' | 'starts_at'>> = field === 'title'
    ? { title }
    : field === 'summary'
      ? { summary: summary || null }
      : { starts_at: fromLocalInput(draftDate.value) }
  savingField.value = true
  const res = await api.call(() => $fetch(`/api/meetings/meetings/${m.id}`, { method: 'PATCH', body }))
  savingField.value = false
  if (!res) return
  Object.assign(m, body)
  editing.value = null
}

// The AI draft opens the summary for editing so it is reviewed before saving.
const draftingSummary = ref(false)

async function draftSummaryWithAi() {
  const m = meeting.value
  if (!m?.can_edit || draftingSummary.value) return
  draftingSummary.value = true
  const res = await api.call(() => $fetch<{ summary: string }>(`/api/meetings/meetings/${m.id}/ai/summary-line`, { method: 'POST' }))
  draftingSummary.value = false
  if (!res?.summary) return
  if (editing.value !== 'summary') startEditing('summary')
  draftSummary.value = res.summary
}

const editOpen = ref(false)
const deleteOpen = ref(false)
const deleting = ref(false)

function openEdit() {
  editOpen.value = true
}

function openDelete() {
  deleteOpen.value = true
}

const deleteDescription = computed(() => {
  const n = meeting.value?.tasks.total ?? 0
  const tasks = n === 0 ? '' : n === 1 ? ', its task' : `, its ${n} tasks`
  return `Its notes${tasks}, transcript and files are deleted for everyone.`
})

const menuItems = computed(() => {
  const m = meeting.value
  if (!m) return []
  const groups: { label: string, icon: string, color?: 'error', onSelect: () => void }[][] = []
  if (m.can_edit) groups.push([{ label: 'Edit details', icon: 'i-lucide-pencil', onSelect: openEdit }])
  if (m.can_delete) groups.push([{ label: 'Delete meeting', icon: 'i-lucide-trash-2', color: 'error', onSelect: openDelete }])
  return groups
})

async function confirmDelete() {
  deleting.value = true
  const res = await api.call(() => $fetch(`/api/meetings/meetings/${meetingId.value}`, { method: 'DELETE' }))
  deleting.value = false
  if (!res) return
  deleteOpen.value = false
  await navigateTo('/meetings')
}
</script>

<template>
  <!-- Pulls into half of the layout's padding and, on wide screens, fills the window below its top bar. -->
  <div class="flex flex-col gap-3 lg:h-[calc(100dvh-57px-2rem)] -mx-2 -my-3 sm:-mx-3 lg:-mx-4 lg:-my-4">
    <UButton
      v-if="loading || notFound || !meeting"
      to="/meetings"
      icon="i-lucide-arrow-left"
      variant="link"
      color="neutral"
      size="sm"
      class="px-0"
    >
      Meetings
    </UButton>

    <div
      v-if="loading"
      class="py-12 text-center text-(--ui-text-muted)"
    >
      Loading…
    </div>

    <UEmpty
      v-else-if="notFound || !meeting"
      icon="i-lucide-calendar-x"
      title="Meeting not found"
      description="It may have been deleted, or it is private to its participants."
    />

    <template v-else>
      <div class="shrink-0 space-y-0.5">
        <div class="flex items-center gap-x-3 gap-y-1 flex-wrap">
          <UButton
            to="/meetings"
            icon="i-lucide-arrow-left"
            variant="ghost"
            color="neutral"
            size="sm"
            aria-label="Back to meetings"
          />
          <!-- Title and date edit in place: click to edit, Enter or leaving the field saves, Escape cancels. -->
          <UInput
            v-if="editing === 'title'"
            v-model="draftTitle"
            autofocus
            :loading="savingField"
            class="flex-1 min-w-48"
            :ui="{ base: 'text-lg font-semibold' }"
            aria-label="Meeting title"
            @keydown.enter.prevent="saveField"
            @keydown.esc="editing = null"
            @blur="saveField"
          />
          <h1
            v-else
            class="text-lg font-semibold truncate min-w-0 flex"
          >
            <button
              v-if="meeting.can_edit"
              type="button"
              class="min-w-0 truncate text-left rounded-md -mx-1.5 px-1.5 cursor-text hover:bg-(--ui-bg-elevated)"
              title="Edit title"
              @click="startEditing('title')"
            >
              {{ meeting.title }}
            </button>
            <template v-else>
              {{ meeting.title }}
            </template>
          </h1>
          <UInput
            v-if="editing === 'date'"
            v-model="draftDate"
            type="datetime-local"
            size="sm"
            autofocus
            :loading="savingField"
            aria-label="Meeting date and time"
            @keydown.enter.prevent="saveField"
            @keydown.esc="editing = null"
            @blur="saveField"
          />
          <button
            v-else-if="meeting.can_edit"
            type="button"
            class="hidden md:inline whitespace-nowrap text-sm text-(--ui-text-muted) rounded -mx-1 px-1 cursor-text hover:bg-(--ui-bg-elevated) hover:text-(--ui-text)"
            title="Edit date and time"
            @click="startEditing('date')"
          >
            {{ formatMeetingDay(meeting.starts_at) }}
          </button>
          <span
            v-else
            class="hidden md:inline text-sm text-(--ui-text-muted) whitespace-nowrap"
          >
            {{ formatMeetingDay(meeting.starts_at) }}
          </span>
          <span
            v-if="meeting.location"
            class="hidden md:inline-flex items-center gap-1.5 min-w-0 max-w-64 text-sm text-(--ui-text-muted)"
            :title="meeting.location"
          >
            <UIcon
              name="i-lucide-map-pin"
              class="size-4 shrink-0"
            />
            <span class="truncate">{{ meeting.location }}</span>
          </span>
          <span
            v-if="meeting.tags.length"
            class="hidden md:inline-flex flex-wrap items-center gap-1"
          >
            <UIcon
              name="i-lucide-tag"
              class="size-4 text-(--ui-text-muted)"
            />
            <UBadge
              v-for="t in meeting.tags"
              :key="t"
              color="neutral"
              variant="soft"
              size="sm"
            >
              {{ t }}
            </UBadge>
          </span>
          <UTabs
            v-model="tab"
            :items="tabs"
            :content="false"
            variant="link"
            size="sm"
            class="ms-auto"
          />
          <UButton
            icon="i-lucide-panel-right-open"
            variant="soft"
            color="neutral"
            size="sm"
            class="lg:hidden"
            aria-label="Participants, tasks and my notes"
            :aria-expanded="sidePanelOpen"
            @click="openTasksAndPeople"
          >
            <span class="hidden sm:inline">Tasks and people</span>
          </UButton>
          <UDropdownMenu
            v-if="menuItems.length"
            :items="menuItems"
          >
            <UButton
              icon="i-lucide-ellipsis"
              variant="ghost"
              color="neutral"
              size="sm"
              aria-label="Meeting actions"
            />
          </UDropdownMenu>
        </div>

        <div
          v-if="editing === 'summary'"
          class="ps-11 lg:me-[23rem]"
        >
          <UTextarea
            v-model="draftSummary"
            autofocus
            autoresize
            :rows="1"
            :maxlength="MEETINGS_MAX_SUMMARY_CHARS"
            :loading="savingField"
            placeholder="One line on what this meeting covered"
            size="sm"
            class="w-full"
            aria-label="Meeting summary"
            @focus="caretToEnd"
            @keydown.enter.prevent="saveField"
            @keydown.esc="editing = null"
            @blur="saveField"
          >
            <template
              v-if="summaryLineAi"
              #trailing
            >
              <UTooltip text="Draft with AI">
                <UButton
                  icon="i-lucide-sparkles"
                  variant="link"
                  color="neutral"
                  size="sm"
                  aria-label="Draft with AI"
                  :loading="draftingSummary"
                  @mousedown.prevent
                  @click="draftSummaryWithAi"
                />
              </UTooltip>
            </template>
          </UTextarea>
        </div>
        <div
          v-else-if="meeting.summary || meeting.can_edit"
          class="flex items-start gap-1 min-w-0 ps-11 lg:me-[23rem] text-sm"
        >
          <button
            v-if="meeting.can_edit"
            type="button"
            class="min-w-0 truncate text-left rounded -mx-1 px-1 cursor-text hover:bg-(--ui-bg-elevated)"
            :class="meeting.summary ? 'text-(--ui-text-toned)' : 'text-(--ui-text-dimmed)'"
            title="Edit summary"
            @click="startEditing('summary')"
          >
            {{ meeting.summary || 'Add a one-line summary' }}
          </button>
          <button
            v-else
            type="button"
            class="min-w-0 text-left rounded -mx-1 px-1 text-(--ui-text-toned) hover:bg-(--ui-bg-elevated)"
            :class="summaryExpanded ? 'break-words' : 'truncate'"
            :aria-expanded="summaryExpanded"
            :title="summaryExpanded ? undefined : meeting.summary ?? undefined"
            @click="summaryExpanded = !summaryExpanded"
          >
            {{ meeting.summary }}
          </button>
          <UTooltip
            v-if="meeting.can_edit && summaryLineAi"
            text="Draft from the meeting notes and transcript"
          >
            <UButton
              icon="i-lucide-sparkles"
              :label="meeting.summary ? undefined : 'Write with AI'"
              variant="ghost"
              color="neutral"
              size="xs"
              aria-label="Draft the summary with AI"
              :loading="draftingSummary"
              @click="draftSummaryWithAi"
            />
          </UTooltip>
        </div>
      </div>

      <div class="flex flex-col lg:flex-row gap-4 lg:flex-1 lg:min-h-0">
        <div class="min-w-0 lg:flex-1 lg:min-h-0 lg:overflow-y-auto">
          <MeetingsTeamNotes
            v-if="tab === 'notes'"
            :meeting-id="meeting.id"
          />
          <MeetingsTranscript
            v-else-if="tab === 'transcript'"
            :meeting="meeting"
            @changed="loadMeeting"
          />
          <MeetingsFiles
            v-else
            :meeting="meeting"
            @changed="loadMeeting"
          />
        </div>

        <!-- Below lg the side cards slide in over the page. It is the same element restyled, so the cards stay mounted and keep unsaved private notes. -->
        <div
          class="lg:hidden fixed inset-0 z-40 bg-(--ui-bg-inverted)/40 transition-opacity duration-200"
          :class="sidePanelOpen ? 'opacity-100' : 'opacity-0 pointer-events-none'"
          aria-hidden="true"
          @click="sidePanelOpen = false"
        />
        <div
          class="space-y-4 lg:w-[22rem] lg:shrink-0 lg:min-h-0 lg:overflow-y-auto max-lg:fixed max-lg:inset-y-0 max-lg:right-0 max-lg:z-50 max-lg:w-[min(24rem,92vw)] max-lg:overflow-y-auto max-lg:overscroll-contain max-lg:bg-(--ui-bg) max-lg:p-3 max-lg:shadow-xl max-lg:transition-[translate,visibility] max-lg:duration-200"
          :class="sidePanelOpen ? '' : 'max-lg:translate-x-full max-lg:invisible'"
          @keydown.esc="sidePanelOpen = false"
        >
          <div class="lg:hidden flex items-center justify-between gap-2">
            <span class="font-semibold">{{ meeting.title }}</span>
            <UButton
              icon="i-lucide-x"
              variant="ghost"
              color="neutral"
              size="sm"
              aria-label="Close"
              @click="sidePanelOpen = false"
            />
          </div>
          <MeetingsCommentsPanel
            v-if="comments.open.value"
            :comments="comments"
            @close="comments.open.value = false"
          />
          <!-- Hidden rather than unmounted, so my notes keep any edit not saved yet. -->
          <div
            v-show="!comments.open.value"
            class="space-y-4"
          >
            <MeetingsParticipants
              :meeting="meeting"
              :users="users"
              @changed="loadMeeting"
            />
            <MeetingsTasks
              :meeting="meeting"
              :users="users"
              :ai-available="tasksAi"
              @changed="loadMeeting"
            />
            <MeetingsNotes
              :key="meeting.id"
              :meeting="meeting"
              :ai-available="summaryAi"
            />
          </div>
        </div>
      </div>

      <MeetingsForm
        v-model:open="editOpen"
        :meeting="meeting"
        @saved="loadMeeting"
      />

      <ConfirmModal
        v-model:open="deleteOpen"
        title="Delete this meeting?"
:description="deleteDescription"
        confirm-label="Delete meeting"
        :loading="deleting"
        @confirm="confirmDelete"
      />
    </template>
  </div>
</template>
