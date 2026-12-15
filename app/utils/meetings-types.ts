export type MeetingVisibility = 'org' | 'private'

export interface MeetingsUser {
  id: string
  display_name: string
  avatar: string
}

export interface MeetingSummary {
  id: string
  title: string
  summary: string | null
  starts_at: string
  location: string | null
  visibility: MeetingVisibility
  tags: string[]
  created_by: MeetingsUser
  updated_at: string
  participants_count: number
  open_tasks: number
  attachments_count: number
  has_transcript: boolean
  // On search results: where the query matched beyond the title or location.
  match?: MeetingSearchMatch | null
}

export type MeetingSearchField = 'notes' | 'transcript' | 'my_notes'

export interface MeetingSearchMatch {
  field: MeetingSearchField
  snippet: string
  // Occurrences of the query across notes, transcript and my notes, and in each.
  count: number
  counts: Record<MeetingSearchField, number>
}

export interface MeetingParticipant {
  id: string
  user: MeetingsUser | null
  name: string | null
  email: string | null
}

export interface MeetingAttachment {
  id: string
  filename: string
  mime_type: string
  size_bytes: number
  url: string
  created_by: MeetingsUser
  created_at: string
}

export interface MeetingNote {
  body_md: string
  updated_at: string
}

export interface MeetingDetail {
  id: string
  title: string
  summary: string | null
  starts_at: string
  location: string | null
  visibility: MeetingVisibility
  transcript: string | null
  tags: string[]
  created_by: MeetingsUser
  created_at: string
  updated_at: string
  can_edit: boolean
  can_delete: boolean
  can_change_visibility: boolean
  participants: MeetingParticipant[]
  attachments: MeetingAttachment[]
  /** The meeting's tasks: all of them, and the ones still open. */
  tasks: { total: number, open: number }
  my_note: MeetingNote | null
}

export interface SuggestedMeetingTask {
  text: string
  assignee_user_id: string | null
  due_date: string | null
}

export interface MeetingNotesRevision {
  id: string
  edited_by: MeetingsUser[]
  restored_from: { id: string, updated_at: string } | null
  created_at: string
  updated_at: string
}

export interface MeetingComment {
  id: string
  author: MeetingsUser | null
  /** Markdown, like a rich text field's value; empty once deleted. */
  body: string
  /** A thread's first comment, deleted while it had replies. */
  deleted: boolean
  /** Name of the connected app it came through; null for the web. */
  via_client: string | null
  created_at: string
  edited_at: string | null
}

/** A comment thread on a meeting's shared notes; its first comment starts it. */
export interface MeetingCommentThread {
  id: string
  /** Where its text sits in the notes; null for a comment on the notes as a whole. */
  anchor: { start: string, end: string } | null
  /** The text it was made on, as it read then. */
  quote: string | null
  /** The text it was made on is no longer in the notes. */
  text_removed: boolean
  resolved_at: string | null
  resolved_by: MeetingsUser | null
  created_at: string
  comments: MeetingComment[]
}
