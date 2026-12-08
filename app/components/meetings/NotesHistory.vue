<script setup lang="ts">
// The shared notes' versions, newest first: pick one to read it, and restore
// it when you can edit the meeting.
import type { MeetingNotesRevision } from '../../utils/meetings-types'
import { formatMeetingsMoment } from '../../utils/meetings-format'
import { useMeetingsApi } from '../../composables/useMeetingsApi'
import { meetingsNotesExtensions } from '../../utils/meetings-notes-editor'

const props = defineProps<{
  meetingId: string
  canEdit: boolean
}>()

const open = defineModel<boolean>('open', { default: false })

const api = useMeetingsApi()
const toast = useToast()
const confirmAction = useConfirm()

const base = computed(() => `/api/meetings/meetings/${props.meetingId}/document/revisions`)
const revisions = ref<MeetingNotesRevision[]>([])
const loading = ref(false)
const selectedId = ref<string | null>(null)
const body = ref<string | null>(null)
const restoring = ref(false)

const selected = computed(() => revisions.value.find(r => r.id === selectedId.value) ?? null)
const selectedIsCurrent = computed(() => !!selectedId.value && selectedId.value === revisions.value[0]?.id)
const notesExtensions = meetingsNotesExtensions()

async function loadRevisions() {
  loading.value = true
  const res = await api.call(() => $fetch<{ revisions: MeetingNotesRevision[] }>(base.value))
  loading.value = false
  revisions.value = res?.revisions ?? []
  await select(revisions.value[0]?.id ?? null)
}

// Only the latest pick's text is shown when picks overlap.
let bodyRequest = 0
async function select(id: string | null) {
  selectedId.value = id
  body.value = null
  if (!id) return
  const request = ++bodyRequest
  const res = await api.call(() => $fetch<{ revision: { body_md: string } }>(`${base.value}/${id}`))
  if (request === bodyRequest) body.value = res?.revision.body_md ?? null
}

watch(open, (isOpen) => {
  if (isOpen) loadRevisions()
}, { immediate: true })

async function restore() {
  const revision = selected.value
  if (!revision) return
  const confirmed = await confirmAction({
    title: 'Restore this version?',
    description: `The meeting notes change back to how they were on ${formatMeetingsMoment(revision.updated_at)}, for everyone. The notes as they are now stay in the history.`,
    confirmLabel: 'Restore',
    color: 'primary'
  })
  if (!confirmed) return
  restoring.value = true
  const res = await api.call(() => $fetch(`${base.value}/${revision.id}/restore`, { method: 'POST' }))
  restoring.value = false
  if (!res) return
  toast.add({ title: 'Version restored', color: 'success' })
  open.value = false
}
</script>

<template>
  <USlideover
    v-model:open="open"
    title="Version history"
    :ui="{ content: 'sm:max-w-4xl', body: 'flex flex-col min-h-0' }"
  >
    <template #body>
      <p
        v-if="loading"
        class="text-sm text-(--ui-text-muted)"
      >
        Loading…
      </p>
      <p
        v-else-if="revisions.length === 0"
        class="text-sm text-(--ui-text-muted)"
      >
        No versions yet. They start once someone writes in the notes.
      </p>
      <div
        v-else
        class="flex-1 min-h-0 grid grid-cols-1 grid-rows-[auto_minmax(0,1fr)] sm:grid-rows-1 sm:grid-cols-[15rem_minmax(0,1fr)] gap-4"
      >
        <ul class="space-y-1 overflow-y-auto max-h-48 sm:max-h-none">
          <li
            v-for="(r, i) in revisions"
            :key="r.id"
          >
            <button
              type="button"
              class="w-full text-left rounded-md px-3 py-2 cursor-pointer"
              :class="r.id === selectedId ? 'bg-(--ui-bg-elevated)' : 'hover:bg-(--ui-bg-elevated)/50'"
              :aria-pressed="r.id === selectedId"
              @click="select(r.id)"
            >
              <span class="flex items-center gap-2">
                <span class="flex-1 text-sm font-medium text-(--ui-text-highlighted)">{{ formatMeetingsMoment(r.updated_at) }}</span>
                <UBadge
                  v-if="i === 0"
                  color="neutral"
                  variant="subtle"
                  size="sm"
                >
                  Current
                </UBadge>
              </span>
              <span class="mt-1 flex items-center gap-2 text-xs text-(--ui-text-muted)">
                <span
                  v-if="r.edited_by.length"
                  class="flex -space-x-1"
                >
                  <UTooltip
                    v-for="u in r.edited_by"
                    :key="u.id"
                    :text="u.display_name"
                  >
                    <UAvatar
                      v-bind="userAvatarProps({ id: u.id, name: u.display_name, image: u.avatar })"
                      size="2xs"
                      class="ring-1 ring-(--ui-bg)"
                    />
                  </UTooltip>
                </span>
                <span
                  v-if="r.restored_from"
                  class="truncate"
                >
                  Restored from {{ formatMeetingsMoment(r.restored_from.updated_at) }}
                </span>
              </span>
            </button>
          </li>
        </ul>

        <div class="min-h-0 overflow-y-auto rounded-md border border-(--ui-border)">
          <p
            v-if="body === null"
            class="px-4 py-3 text-sm text-(--ui-text-muted)"
          >
            Loading…
          </p>
          <p
            v-else-if="!body.trim()"
            class="px-4 py-3 text-sm text-(--ui-text-muted)"
          >
            The notes were empty.
          </p>
          <UEditor
            v-else
            :key="selectedId ?? ''"
            :model-value="body"
            content-type="markdown"
            :extensions="notesExtensions"
            :editable="false"
            :image="false"
            :mention="false"
            class="meetings-notes-body"
            :ui="{ base: 'px-4 py-3 sm:px-6' }"
          />
        </div>
      </div>
    </template>

    <template
      v-if="canEdit && selected && !selectedIsCurrent"
      #footer
    >
      <div class="flex justify-end w-full">
        <UButton
          icon="i-lucide-history"
          :loading="restoring"
          :disabled="body === null"
          @click="restore"
        >
          Restore this version
        </UButton>
      </div>
    </template>
  </USlideover>
</template>
