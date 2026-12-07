// Version history of a meeting's shared notes. Every save of the notes lands
// in a revision: edits within REVISION_WINDOW of a revision starting fold into
// it, so a long stretch of typing leaves one version every ten minutes rather
// than one per keystroke burst.
import type { H3Event } from 'h3'
import { sql } from 'kysely'
import { meetingsUuid, type MeetingsTx } from './meetings-helpers'

const REVISION_WINDOW = '10 minutes'

export function requireMeetingsRevisionId(event: H3Event): string {
  const id = getRouterParam(event, 'revisionId')
  if (!id || !meetingsUuid.safeParse(id).success) {
    throw createError({ statusCode: 404, statusMessage: 'Version not found' })
  }
  return id
}

export interface MeetingsRevisionBaseline {
  markdown: string
  at: Date
  by: string | null
}

export interface MeetingsRevisionInput {
  meetingId: string
  markdown: string
  editors: string[]
  // Start a new revision even if the latest one is still within its window.
  startNew: boolean
  restoredFrom: string | null
  // The notes as saved before revisions were kept, recorded first when the
  // meeting has no revision yet.
  baseline: (() => MeetingsRevisionBaseline | null) | null
}

export async function recordMeetingsRevision(tx: MeetingsTx, input: MeetingsRevisionInput): Promise<void> {
  const latest = await tx
    .selectFrom('meetings_document_revisions')
    .select(['id', 'body_md', 'edited_by', sql<boolean>`created_at > now() - ${sql.lit(REVISION_WINDOW)}::interval`.as('recent')])
    .where('meeting_id', '=', input.meetingId)
    .orderBy('created_at', 'desc')
    .limit(1)
    .executeTakeFirst()

  let previous = latest?.body_md ?? null
  if (!latest) {
    const baseline = input.baseline?.()
    if (baseline && baseline.markdown.trim()) {
      await tx
        .insertInto('meetings_document_revisions')
        .values({
          meeting_id: input.meetingId,
          body_md: baseline.markdown,
          edited_by: baseline.by ? [baseline.by] : [],
          created_at: baseline.at,
          updated_at: baseline.at
        })
        .execute()
      previous = baseline.markdown
    }
  }

  if (previous === null ? !input.markdown.trim() : previous === input.markdown) return

  if (latest?.recent && !input.startNew && !input.restoredFrom) {
    await tx
      .updateTable('meetings_document_revisions')
      .set({
        body_md: input.markdown,
        edited_by: [...new Set([...latest.edited_by, ...input.editors])],
        updated_at: sql`now()`
      })
      .where('id', '=', latest.id)
      .execute()
    return
  }

  await tx
    .insertInto('meetings_document_revisions')
    .values({
      meeting_id: input.meetingId,
      body_md: input.markdown,
      edited_by: input.editors,
      restored_from: input.restoredFrom
    })
    .execute()
}
