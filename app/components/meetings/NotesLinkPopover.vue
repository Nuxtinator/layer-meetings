<script setup lang="ts">
// The small card that opens under a card link ("#") or a web link clicked in
// the meeting notes, as Google Docs does: what it points at, with Open, Open
// in a new tab and Copy link. Cmd/Ctrl-click skips it and opens a new tab.
export interface MeetingsNotesLinkTarget {
  /** The chip or link that was clicked; the card sits under it. */
  el: HTMLElement
  kind: 'record' | 'link'
  /** The in-app path or the URL. */
  href: string
  label: string
  /** For a record: its type key, for the type's icon and name. */
  typeKey?: string
}

const props = defineProps<{
  target: MeetingsNotesLinkTarget | null
}>()

const emit = defineEmits<{ close: [] }>()

const toast = useToast()
const router = useRouter()
const { types, ensureTypes } = useRecordsTypes()
watch(() => props.target, (t) => {
  if (t?.kind === 'record') ensureTypes().catch(() => {})
})

const open = computed({
  get: () => !!props.target,
  set: (v: boolean) => {
    if (!v) emit('close')
  }
})

const type = computed(() => props.target?.typeKey ? types.value.find(t => t.key === props.target!.typeKey) : undefined)
const icon = computed(() => props.target?.kind === 'record' ? type.value?.icon ?? 'i-lucide-hash' : 'i-lucide-globe')
const caption = computed(() => {
  const t = props.target
  if (!t) return ''
  if (t.kind === 'record') return type.value?.labelSingular ?? 'Card'
  try {
    return new URL(t.href, window.location.href).host || t.href
  } catch {
    return t.href
  }
})

const internal = computed(() => !!props.target && props.target.href.startsWith('/') && !props.target.href.startsWith('//'))
const absoluteUrl = computed(() => {
  const t = props.target
  if (!t) return ''
  return internal.value ? new URL(router.resolve(t.href).href, window.location.origin).href : t.href
})

function openHere() {
  const t = props.target
  if (!t) return
  emit('close')
  if (internal.value) navigateTo(t.href)
  else window.open(t.href, '_blank', 'noopener,noreferrer')
}

function openNewTab() {
  if (!props.target) return
  window.open(absoluteUrl.value, '_blank', 'noopener,noreferrer')
  emit('close')
}

async function copy() {
  try {
    await navigator.clipboard.writeText(absoluteUrl.value)
    toast.add({ title: 'Link copied', color: 'success' })
  } catch {
    toast.add({ title: 'Could not copy the link', color: 'error' })
  }
  emit('close')
}
</script>

<template>
  <UPopover
    v-model:open="open"
    :reference="target?.el"
    :content="{ side: 'bottom', align: 'start', sideOffset: 6 }"
    :ui="{ content: 'w-80 p-1' }"
  >
    <template #content>
      <div
        v-if="target"
        class="flex items-center gap-2 pl-2"
        data-testid="meetings-notes-link-popover"
      >
        <UIcon
          :name="icon"
          class="size-4 shrink-0 text-(--ui-text-muted)"
        />
        <button
          type="button"
          class="flex-1 min-w-0 text-left py-1 cursor-pointer group"
          :title="target.kind === 'link' ? target.href : undefined"
          @click="openHere"
        >
          <span class="block truncate text-sm font-medium text-(--ui-primary) group-hover:underline">{{ target.label }}</span>
          <span class="block truncate text-xs text-(--ui-text-muted)">{{ caption }}</span>
        </button>
        <UTooltip text="Open in new tab">
          <UButton
            icon="i-lucide-external-link"
            color="neutral"
            variant="ghost"
            size="sm"
            aria-label="Open in new tab"
            @click="openNewTab"
          />
        </UTooltip>
        <UTooltip text="Copy link">
          <UButton
            icon="i-lucide-copy"
            color="neutral"
            variant="ghost"
            size="sm"
            aria-label="Copy link"
            @click="copy"
          />
        </UTooltip>
      </div>
    </template>
  </UPopover>
</template>
