<script setup lang="ts">
// One comment thread in the comments panel: the text it was made on (click to
// go to it in the notes), its comments, Resolve or Reopen, and Reply. The
// comments use the records comment look, with edit and delete on your own.
import type { MeetingComment, MeetingCommentThread } from '../../utils/meetings-types'
import { focusMeetingsCommentBox, type MeetingsComments } from '../../composables/useMeetingsComments'

const props = defineProps<{
  thread: MeetingCommentThread
  comments: MeetingsComments
  userId: string | null
}>()

const confirmAction = useConfirm()

const active = computed(() => props.comments.activeId.value === props.thread.id)
const removed = computed(() => props.comments.textRemoved(props.thread))
const resolved = computed(() => !!props.thread.resolved_at)
const replying = ref(false)
const replyBox = ref<HTMLElement | null>(null)
watch(replying, (on) => {
  if (on) focusMeetingsCommentBox(() => replyBox.value, () => replying.value)
})

function asItem(c: MeetingComment) {
  return {
    id: c.id,
    authorId: c.author?.id ?? null,
    authorName: c.author?.display_name ?? 'Unknown user',
    authorAvatarUrl: c.author?.avatar || null,
    body: c.body,
    createdAt: c.created_at,
    editedAt: c.edited_at,
    viaClient: c.via_client,
    images: []
  }
}

function select() {
  if (active.value) return
  props.comments.show(props.thread.id, { showText: !!props.thread.anchor && !removed.value && !resolved.value })
}

function goToText() {
  props.comments.show(props.thread.id, { showText: true })
}

async function remove(c: MeetingComment) {
  const first = c.id === props.thread.id
  const replies = props.thread.comments.length - 1
  if (!await confirmAction({
    title: 'Delete this comment?',
    description: first && replies > 0 ? 'The replies stay, under "Comment deleted".' : undefined,
    confirmLabel: 'Delete',
    color: 'error'
  })) return
  await props.comments.remove(c.id)
}

async function reply(body: string) {
  await props.comments.reply(props.thread.id, body)
  replying.value = false
}
</script>

<template>
  <article
    :id="`meetings-thread-${thread.id}`"
    class="rounded-lg border bg-(--ui-bg) transition-colors"
    :class="active ? 'border-amber-500 ring-1 ring-amber-500' : 'border-(--ui-border)'"
    @click="select"
  >
    <div
      v-if="thread.quote"
      class="flex items-start gap-2 px-3 pt-2.5"
    >
      <button
        v-if="!removed && !resolved"
        type="button"
        class="flex-1 min-w-0 text-left text-xs text-(--ui-text-toned) border-s-2 border-amber-500 ps-2 line-clamp-2 hover:text-(--ui-text-highlighted)"
        title="Show in the notes"
        @click.stop="goToText"
      >
        {{ thread.quote }}
      </button>
      <p
        v-else
        class="flex-1 min-w-0 text-xs text-(--ui-text-muted) border-s-2 border-(--ui-border-accented) ps-2 line-clamp-2"
      >
        {{ thread.quote }}
      </p>
    </div>

    <template
      v-for="c in thread.comments"
      :key="c.id"
    >
      <p
        v-if="c.deleted"
        class="px-4 py-2 text-sm italic text-(--ui-text-dimmed)"
      >
        Comment deleted
      </p>
      <RecordsCommentBubble
        v-else
        :comment="asItem(c)"
        :own="!!userId && c.author?.id === userId"
        @save="body => comments.edit(c.id, body)"
        @remove="remove(c)"
      />
    </template>

    <div
      v-if="resolved"
      class="flex items-center gap-2 px-4 pb-2.5 text-xs text-(--ui-text-muted)"
    >
      <UIcon
        name="i-lucide-circle-check"
        class="size-3.5 shrink-0"
      />
      <span class="truncate">Resolved{{ thread.resolved_by ? ` by ${thread.resolved_by.display_name}` : '' }}</span>
      <RelativeTime :value="thread.resolved_at!" />
      <UButton
        icon="i-lucide-rotate-ccw"
        label="Reopen"
        variant="ghost"
        color="neutral"
        size="xs"
        class="ms-auto"
        @click.stop="comments.setResolved(thread.id, false)"
      />
    </div>
    <div
      v-else-if="replying"
      ref="replyBox"
      class="relative px-3 pb-3"
      @click.stop
    >
      <RecordsCommentComposer
        :submit="reply"
        submit-label="Reply"
        placeholder="Reply… (@ to mention someone)"
      />
      <!-- Sits on the composer's button row, which leaves its start empty. -->
      <UButton
        label="Cancel"
        variant="link"
        color="neutral"
        size="sm"
        class="absolute bottom-3 start-3"
        @click="replying = false"
      />
    </div>
    <div
      v-else
      class="flex items-center gap-1 px-3 pb-2"
    >
      <UButton
        icon="i-lucide-reply"
        label="Reply"
        variant="ghost"
        color="neutral"
        size="xs"
        @click.stop="replying = true; select()"
      />
      <UButton
        icon="i-lucide-check"
        label="Resolve"
        variant="ghost"
        color="neutral"
        size="xs"
        @click.stop="comments.setResolved(thread.id, true)"
      />
    </div>
  </article>
</template>
