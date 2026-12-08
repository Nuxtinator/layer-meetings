// Which side-panel cards (participants, tasks, my notes) this person has
// folded. It is a way of viewing, so it lives in their browser and applies to
// every meeting.
import type { Ref } from 'vue'

const STORAGE_KEY = 'meetings:collapsed-panels'

let collapsed: Ref<string[]> | null = null

function collapsedPanels(): Ref<string[]> {
  if (!collapsed) {
    let saved: string[] = []
    try {
      const parsed: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]')
      if (Array.isArray(parsed)) saved = parsed.filter((s): s is string => typeof s === 'string')
    } catch {
      // No storage, or unreadable: every card starts open.
    }
    collapsed = ref(saved)
  }
  return collapsed
}

export function useMeetingsPanelCollapsed(panel: string) {
  const panels = collapsedPanels()
  return computed({
    get: () => panels.value.includes(panel),
    set: (fold: boolean) => {
      const rest = panels.value.filter(p => p !== panel)
      panels.value = fold ? [...rest, panel] : rest
      try {
        if (panels.value.length) localStorage.setItem(STORAGE_KEY, JSON.stringify(panels.value))
        else localStorage.removeItem(STORAGE_KEY)
      } catch {
        // Storage unavailable: the fold lasts until the page reloads.
      }
    }
  })
}
