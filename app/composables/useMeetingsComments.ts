// A meeting's comment threads, shared by the page, the notes editor (which
// draws their highlights and says where each one's text now is) and the
// comments panel. The page creates it with provideMeetingsComments; the notes
// and the panel read it with useMeetingsComments.
import type { InjectionKey } from 'vue'
import type { MeetingCommentThread } from '../utils/meetings-types'
import type { MeetingsCommentAnchor } from '../utils/meetings-comment-anchors'
import { useMeetingsApi } from './useMeetingsApi'

/** Where each anchored open thread's text sits in the notes; null once that text is gone. */
export type MeetingsCommentPositions = Map<string, { from: number, to: number } | null>

function createMeetingsComments(meetingId: () => string) {
  const api = useMeetingsApi()
  const threads = ref<MeetingCommentThread[]>([])
  const loaded = ref(false)
  /** The side panel shows the comments instead of tasks, people and my notes. */
  const open = ref(false)
  const activeId = ref<string | null>(null)
  /** A comment being written: on selected text, or (anchor null) on the notes as a whole. */
  const draft = ref<{ anchor: MeetingsCommentAnchor | null } | null>(null)
  /** Reported by the notes editor while it is on screen and in sync; null otherwise. */
  const positions = shallowRef<MeetingsCommentPositions | null>(null)
  /** Bumped to ask the page to show the panel (it slides over the notes on narrow screens). */
  const panelRequest = ref(0)
  /** A thread whose text the notes should bring into view once they have it on screen. */
  const pendingText = ref<string | null>(null)

  let loading: Promise<void> | null = null
  let again = false
  async function refresh(): Promise<void> {
    if (loading) {
      again = true
      return loading
    }
    loading = (async () => {
      do {
        again = false
        const id = meetingId()
        try {
          const res = await $fetch<{ threads: MeetingCommentThread[] }>(`/api/meetings/meetings/${id}/comments`)
          if (id === meetingId()) {
            threads.value = res.threads
            loaded.value = true
          }
        } catch {
          // Shown as before; the next change or reconnect fetches again.
        }
      } while (again)
    })()
    try {
      await loading
    } finally {
      loading = null
    }
  }

  watch(meetingId, () => {
    threads.value = []
    loaded.value = false
    activeId.value = null
    draft.value = null
    refresh()
  })

  const openThreads = computed(() => threads.value.filter(t => !t.resolved_at))
  const count = computed(() => openThreads.value.length)

  function textRemoved(t: MeetingCommentThread): boolean {
    if (!t.anchor) return false
    const at = positions.value
    return at?.has(t.id) ? at.get(t.id) === null : t.text_removed
  }

  const groups = computed(() => {
    const at = positions.value
    const general = openThreads.value.filter(t => !t.anchor)
    const inNotes = openThreads.value
      .filter(t => t.anchor && !textRemoved(t))
      .sort((a, b) => (at?.get(a.id)?.from ?? Infinity) - (at?.get(b.id)?.from ?? Infinity))
    const removed = openThreads.value.filter(t => textRemoved(t))
    const resolved = threads.value
      .filter(t => t.resolved_at)
      .sort((a, b) => b.resolved_at!.localeCompare(a.resolved_at!))
    return { general, inNotes, removed, resolved }
  })

  /** Opens the panel, on one thread when given; `showText` also brings its text into view. */
  function show(threadId: string | null = null, opts: { showText?: boolean } = {}) {
    open.value = true
    activeId.value = threadId
    panelRequest.value++
    pendingText.value = threadId && opts.showText ? threadId : null
  }

  function startDraft(anchor: MeetingsCommentAnchor | null) {
    draft.value = { anchor }
    activeId.value = null
    open.value = true
    panelRequest.value++
  }

  function cancelDraft() {
    draft.value = null
  }

  // Thrown errors reach the comment box, which shows them and keeps the text.
  async function submitDraft(body: string) {
    const anchor = draft.value?.anchor ?? null
    const res = await $fetch<{ id: string }>(`/api/meetings/meetings/${meetingId()}/comments`, {
      method: 'POST',
      body: { body, anchor }
    })
    draft.value = null
    activeId.value = res.id
    await refresh()
  }

  async function reply(threadId: string, body: string) {
    await $fetch(`/api/meetings/comments/${threadId}/replies`, { method: 'POST', body: { body } })
    await refresh()
  }

  async function edit(commentId: string, body: string) {
    const res = await api.call(() => $fetch(`/api/meetings/comments/${commentId}`, { method: 'PATCH', body: { body } }))
    await refresh()
    return !!res
  }

  async function remove(commentId: string) {
    const res = await api.call(() => $fetch(`/api/meetings/comments/${commentId}`, { method: 'DELETE' }))
    if (res) await refresh()
  }

  async function setResolved(threadId: string, resolved: boolean) {
    const res = await api.call(() => $fetch(`/api/meetings/comments/${threadId}/resolve`, { method: 'POST', body: { resolved } }))
    if (!res) return
    if (resolved && activeId.value === threadId) activeId.value = null
    await refresh()
  }

  return {
    threads,
    loaded,
    open,
    activeId,
    draft,
    positions,
    panelRequest,
    pendingText,
    openThreads,
    count,
    groups,
    textRemoved,
    refresh,
    show,
    startDraft,
    cancelDraft,
    submitDraft,
    reply,
    edit,
    remove,
    setResolved
  }
}

export type MeetingsComments = ReturnType<typeof createMeetingsComments>

/**
 * Focuses the comment box inside `container` once its editor has mounted,
 * which is a little after the box itself; gives up when `still()` turns false.
 */
export async function focusMeetingsCommentBox(container: () => HTMLElement | null, still: () => boolean = () => true) {
  await nextTick()
  for (let i = 0; i < 60 && still(); i++) {
    const box = container()?.querySelector<HTMLElement>('[contenteditable="true"]')
    if (box) {
      box.focus()
      return
    }
    await new Promise(resolve => requestAnimationFrame(resolve))
  }
}

const KEY: InjectionKey<MeetingsComments> = Symbol('meetings-comments')

export function provideMeetingsComments(meetingId: () => string): MeetingsComments {
  const comments = createMeetingsComments(meetingId)
  provide(KEY, comments)
  return comments
}

export function useMeetingsComments(): MeetingsComments | null {
  return inject(KEY, null)
}
