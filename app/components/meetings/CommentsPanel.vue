<script setup lang="ts">
// The comments on the meeting's shared notes, shown in the side panel in place
// of tasks, people and my notes. Comments on the notes as a whole come first,
// then threads in the order their text appears in the notes, then those whose
// text has been removed, then resolved ones, folded away.
import { focusMeetingsCommentBox, type MeetingsComments } from '../../composables/useMeetingsComments'

const props = defineProps<{
  comments: MeetingsComments
}>()

const emit = defineEmits<{
  close: []
}>()

const { user } = useAuth()
const userId = computed<string | null>(() => user.value?.id ?? null)

const groups = computed(() => props.comments.groups.value)
const draft = computed(() => props.comments.draft.value)
const resolvedOpen = ref(false)
const isEmpty = computed(() => !draft.value && props.comments.threads.value.length === 0)

// Focus moves to the new comment's box: left in the notes, typing would replace the selected text.
const draftBox = ref<HTMLElement | null>(null)
watch(draft, async (d) => {
  if (!d) return
  await nextTick()
  draftBox.value?.scrollIntoView({ block: 'nearest' })
  await focusMeetingsCommentBox(() => draftBox.value, () => draft.value === d)
}, { immediate: true })

watch(() => props.comments.activeId.value, async (id) => {
  if (!id) return
  if (props.comments.threads.value.find(t => t.id === id)?.resolved_at) resolvedOpen.value = true
  await nextTick()
  document.getElementById(`meetings-thread-${id}`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
}, { immediate: true })
</script>

<template>
  <UCard :ui="{ body: 'p-0 sm:p-0' }">
    <template #header>
      <div class="flex items-center gap-2">
        <UButton
          icon="i-lucide-arrow-left"
          variant="ghost"
          color="neutral"
          size="xs"
          class="-ms-1.5"
          aria-label="Back to tasks and people"
          @click="emit('close')"
        />
        <h2 class="font-semibold flex-1 min-w-0">
          Comments
        </h2>
        <span class="text-xs text-(--ui-text-muted)">{{ comments.count.value }} open</span>
        <UTooltip text="Comment on the notes as a whole">
          <UButton
            icon="i-lucide-plus"
            variant="ghost"
            color="neutral"
            size="xs"
            aria-label="Comment on the notes as a whole"
            @click="comments.startDraft(null)"
          />
        </UTooltip>
        <InfoTip text="Select text in the notes to comment on it, or use + to comment on the notes as a whole. Comments stay out of the notes. A reply tells everyone in the thread, and @ tells the person you mention. Resolved comments are kept at the bottom and can be reopened." />
      </div>
    </template>

    <div
      v-if="draft"
      ref="draftBox"
      class="relative p-3 space-y-2 border-b border-(--ui-border)"
    >
      <p
        v-if="draft.anchor"
        class="text-xs text-(--ui-text-toned) border-s-2 border-amber-500 ps-2 line-clamp-3"
      >
        {{ draft.anchor.quote }}
      </p>
      <p
        v-else
        class="text-xs text-(--ui-text-muted)"
      >
        On the notes as a whole
      </p>
      <RecordsCommentComposer
        :submit="comments.submitDraft"
        placeholder="Add a comment… (@ to mention someone)"
      />
      <!-- Sits on the composer's button row, which leaves its start empty. -->
      <UButton
        label="Cancel"
        variant="link"
        color="neutral"
        size="sm"
        class="absolute bottom-3 start-3"
        @click="comments.cancelDraft()"
      />
    </div>

    <p
      v-if="isEmpty"
      class="px-4 py-6 text-sm text-center text-(--ui-text-muted)"
    >
      {{ comments.loaded.value ? 'No comments yet. Select text in the notes to comment on it.' : 'Loading…' }}
    </p>

    <div
      v-if="groups.general.length"
      class="p-3 space-y-3"
    >
      <USeparator label="On the whole notes" />
      <MeetingsCommentThread
        v-for="t in groups.general"
        :key="t.id"
        :thread="t"
        :comments="comments"
        :user-id="userId"
      />
    </div>

    <div
      v-if="groups.inNotes.length"
      class="p-3 space-y-3"
    >
      <USeparator
        v-if="groups.general.length || groups.removed.length"
        label="In the notes"
      />
      <MeetingsCommentThread
        v-for="t in groups.inNotes"
        :key="t.id"
        :thread="t"
        :comments="comments"
        :user-id="userId"
      />
    </div>

    <div
      v-if="groups.removed.length"
      class="p-3 space-y-3"
    >
      <USeparator label="Text removed" />
      <MeetingsCommentThread
        v-for="t in groups.removed"
        :key="t.id"
        :thread="t"
        :comments="comments"
        :user-id="userId"
      />
    </div>

    <div
      v-if="groups.resolved.length"
      class="p-3 space-y-3 border-t border-(--ui-border)"
    >
      <UButton
        :icon="resolvedOpen ? 'i-lucide-chevron-down' : 'i-lucide-chevron-right'"
        :label="`Resolved (${groups.resolved.length})`"
        variant="ghost"
        color="neutral"
        size="xs"
        :aria-expanded="resolvedOpen"
        @click="resolvedOpen = !resolvedOpen"
      />
      <template v-if="resolvedOpen">
        <MeetingsCommentThread
          v-for="t in groups.resolved"
          :key="t.id"
          :thread="t"
          :comments="comments"
          :user-id="userId"
        />
      </template>
    </div>
  </UCard>
</template>
