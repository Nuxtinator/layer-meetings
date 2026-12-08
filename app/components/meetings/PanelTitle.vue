<script setup lang="ts">
// A side-panel card's title; clicking it folds the card down to its header.
defineProps<{
  title: string
}>()

const collapsed = defineModel<boolean>('collapsed', { required: true })
</script>

<template>
  <h2 class="font-semibold flex-1 min-w-0">
    <button
      type="button"
      class="inline-flex items-center gap-1.5 -ms-1 ps-1 pe-1.5 rounded hover:bg-(--ui-bg-elevated)"
      :aria-expanded="!collapsed"
      @click="collapsed = !collapsed"
    >
      <UIcon
        name="i-lucide-chevron-down"
        class="size-4 shrink-0 text-(--ui-text-muted) transition-transform"
        :class="collapsed ? '-rotate-90' : ''"
      />
      {{ title }}
    </button>
  </h2>
</template>
