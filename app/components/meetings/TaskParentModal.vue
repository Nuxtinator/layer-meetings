<script setup lang="ts">
// Puts one of the meeting's tasks under a record of another type (a
// deliverable) through one of the task type's parent fields, or takes it out.
import { useMeetingsApi } from '../../composables/useMeetingsApi'

const props = defineProps<{
  task: { id: string, text: string } | null
  field: { key: string, label: string, target: string } | null
  /** The record the task sits under now, when it is of the field's type. */
  currentId: string | null
}>()

const open = defineModel<boolean>('open', { required: true })

const emit = defineEmits<{
  saved: []
}>()

const api = useMeetingsApi()
const shareConfirm = useRecordsShareConfirm()

interface Result {
  id: string
  name: string
}

const term = ref('')
const results = ref<Result[]>([])
const unlisted = ref(0)
const searching = ref(false)
const saving = ref(false)

async function search() {
  if (!props.field) return
  searching.value = true
  try {
    const res = await $fetch<{ items: Result[], total: number }>(`/api/records/entries/${props.field.target}/search`, {
      query: { q: term.value.trim() || undefined, limit: 50 }
    })
    results.value = res.items
    unlisted.value = Math.max(0, res.total - res.items.length)
  } catch {
    // Keep the previous results on a failed search.
  } finally {
    searching.value = false
  }
}

watch(open, (isOpen) => {
  if (!isOpen) return
  term.value = ''
  results.value = []
  search()
})

let timer: ReturnType<typeof setTimeout> | null = null
watch(term, () => {
  if (timer) clearTimeout(timer)
  timer = setTimeout(search, 250)
})
onBeforeUnmount(() => {
  if (timer) clearTimeout(timer)
})

async function save(parentId: string | null) {
  if (!props.task || !props.field) return
  saving.value = true
  const res = await api.call(() => shareConfirm(confirmShare => $fetch(`/api/records/entries/task/${props.task!.id}`, {
    method: 'PATCH',
    body: { fields: { [props.field!.key]: parentId ? [parentId] : [] }, confirmShare }
  })))
  saving.value = false
  if (!res) return
  open.value = false
  emit('saved')
}

const label = computed(() => props.field?.label.toLowerCase() ?? '')
</script>

<template>
  <UModal
    v-model:open="open"
    :title="`Move to ${label}`"
    :description="task?.text"
  >
    <template #body>
      <div class="space-y-3">
        <UInput
          v-model="term"
          icon="i-lucide-search"
          :placeholder="`Find a ${label}`"
          :loading="searching"
          class="w-full"
          autofocus
        />
        <ul class="max-h-80 overflow-y-auto -mx-2">
          <li
            v-for="r in results"
            :key="r.id"
          >
            <button
              type="button"
              class="w-full flex items-center gap-2 rounded-md px-2 py-1.5 text-start text-sm hover:bg-(--ui-bg-elevated) disabled:opacity-50"
              :disabled="saving || r.id === currentId"
              @click="save(r.id)"
            >
              <span class="flex-1 min-w-0 truncate">{{ r.name }}</span>
              <UIcon
                v-if="r.id === currentId"
                name="i-lucide-check"
                class="size-4 shrink-0 text-(--ui-primary)"
              />
            </button>
          </li>
          <li
            v-if="!searching && results.length === 0"
            class="px-2 py-1.5 text-sm text-(--ui-text-muted)"
          >
            No {{ label }} found.
          </li>
          <li
            v-if="unlisted > 0"
            class="px-2 py-1.5 text-xs text-(--ui-text-muted)"
          >
            {{ unlisted }} more · type to find them
          </li>
        </ul>
      </div>
    </template>
    <template
      v-if="currentId"
      #footer
    >
      <UButton
        variant="ghost"
        color="error"
        size="sm"
        icon="i-lucide-unlink"
        :loading="saving"
        @click="save(null)"
      >
        Remove from {{ label }}
      </UButton>
    </template>
  </UModal>
</template>
