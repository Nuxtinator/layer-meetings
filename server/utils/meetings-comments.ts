// Comments on a meeting's shared notes: threads started on selected text or on
// the notes as a whole, with replies, resolve and reopen. Anyone who can open
// the meeting may comment, reply, resolve and reopen; only a comment's author
// may edit or delete it. Replies tell everyone already in the thread, and a
// comment that "@" mentions someone tells them; both only reach people who can
// open the meeting. Every change is pushed to whoever has the notes open.
import type { Selectable } from 'kysely'
import { sql } from 'kysely'
import { z } from 'zod'
import { afterCommit } from '#core/server/utils/after-commit'
import { currentOauthClientId } from '#core/server/utils/bearer-auth'
import { createNotification } from '#core/server/utils/notifications'
import { recordsMentionedUserIds } from '#records/server'
import type { MeetingsCommentsTable } from '../database/schema.d'
import {
  MEETINGS_MAX_QUOTE_CHARS,
  meetingsAnchorForQuote,
  meetingsAnchorLost,
  type MeetingsCommentAnchor
} from '../../app/utils/meetings-comment-anchors'
import type { MeetingCommentThread } from '../../app/utils/meetings-types'
import { MEETINGS_DOC_FIELD } from './meetings-markdown'
import { broadcastMeetingsComments, withMeetingsNotesDoc, type MeetingsDocTarget } from './meetings-documents'
import { loadMeetingsUsers, meetingsUserOrNull, meetingsUuid, type MeetingsTx } from './meetings-helpers'
import { meetingsUsersWhoCanOpen } from './meetings-mentions'

export const MEETINGS_MAX_COMMENT_CHARS = 20_000

export const meetingsCommentBodyInput = z.string().trim().min(1).max(MEETINGS_MAX_COMMENT_CHARS)

export const meetingsCommentAnchorInput = z.object({
  start: z.string().min(1).max(2000),
  end: z.string().min(1).max(2000),
  quote: z.string().trim().min(1).max(MEETINGS_MAX_QUOTE_CHARS)
}).strict()

type CommentRow = Selectable<MeetingsCommentsTable>

interface Actor {
  userId: string
  orgId: string | null
}

// Display names of the connected apps comments came through ("via Claude").
// The oauth layer that owns `oauth_clients` is optional.
async function clientNames(tx: MeetingsTx, ids: (string | null)[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter((id): id is string => !!id))]
  const names = new Map<string, string>(unique.map(id => [id, id]))
  if (unique.length === 0) return names
  const { rows: [exists] } = await sql<{ present: boolean }>`select to_regclass('oauth_clients') is not null as present`.execute(tx)
  if (!exists?.present) return names
  const { rows } = await sql<{ client_id: string, client_name: string | null }>`
    select client_id, client_name from oauth_clients where client_id in (${sql.join(unique)})
  `.execute(tx)
  for (const r of rows) if (r.client_name?.trim()) names.set(r.client_id, r.client_name.trim())
  return names
}

/**
 * A meeting's comment threads, oldest first, each with its comments in order.
 * `text_removed` says the text it was made on is no longer in the notes.
 */
export async function listMeetingsThreads(tx: MeetingsTx, target: MeetingsDocTarget): Promise<MeetingCommentThread[]> {
  const rows = await tx
    .selectFrom('meetings_comments')
    .selectAll()
    .where('meeting_id', '=', target.meetingId)
    .orderBy('created_at', 'asc')
    .orderBy('id', 'asc')
    .execute()
  if (rows.length === 0) return []

  const users = await loadMeetingsUsers(tx, rows.flatMap(r => [r.author_id, r.resolved_by]))
  const clients = await clientNames(tx, rows.map(r => r.client_id))
  const anchored = rows.filter(r => !r.thread_id && r.anchor_start && r.anchor_end)
  const lost = anchored.length
    ? await withMeetingsNotesDoc(tx, target, doc => new Set(anchored.filter(r => meetingsAnchorLost(doc, r.anchor_start!, r.anchor_end!)).map(r => r.id)))
    : new Set<string>()

  const comment = (r: CommentRow) => ({
    id: r.id,
    author: meetingsUserOrNull(users, r.author_id),
    body: r.deleted_at ? '' : r.body,
    deleted: !!r.deleted_at,
    via_client: r.client_id ? clients.get(r.client_id) ?? r.client_id : null,
    created_at: new Date(r.created_at).toISOString(),
    edited_at: r.edited_at ? new Date(r.edited_at).toISOString() : null
  })

  const threads = new Map<string, MeetingCommentThread>()
  for (const r of rows) {
    if (r.thread_id) continue
    threads.set(r.id, {
      id: r.id,
      anchor: r.anchor_start && r.anchor_end ? { start: r.anchor_start, end: r.anchor_end } : null,
      quote: r.quote,
      text_removed: lost.has(r.id),
      resolved_at: r.resolved_at ? new Date(r.resolved_at).toISOString() : null,
      resolved_by: meetingsUserOrNull(users, r.resolved_by),
      created_at: new Date(r.created_at).toISOString(),
      comments: [comment(r)]
    })
  }
  for (const r of rows) {
    if (r.thread_id) threads.get(r.thread_id)?.comments.push(comment(r))
  }
  return [...threads.values()]
}

export async function requireMeetingsComment(tx: MeetingsTx, id: string): Promise<CommentRow> {
  const row = meetingsUuid.safeParse(id).success
    ? await tx.selectFrom('meetings_comments').selectAll().where('id', '=', id).executeTakeFirst()
    : undefined
  if (!row) throw createError({ statusCode: 404, statusMessage: 'Comment not found' })
  return row
}

/** The thread a comment belongs to: itself when it starts one. */
export async function meetingsThreadOf(tx: MeetingsTx, row: CommentRow): Promise<CommentRow> {
  return row.thread_id ? await requireMeetingsComment(tx, row.thread_id) : row
}

function requireAuthor(row: CommentRow, actor: Actor, action: string) {
  if (row.author_id !== actor.userId) {
    throw createError({ statusCode: 403, statusMessage: `Only its author can ${action} a comment` })
  }
  if (row.deleted_at) throw createError({ statusCode: 404, statusMessage: 'Comment not found' })
}

function changed(tx: MeetingsTx, target: MeetingsDocTarget) {
  return afterCommit(tx, async () => broadcastMeetingsComments(target))
}

async function notify(
  tx: MeetingsTx,
  target: MeetingsDocTarget,
  threadId: string,
  actorId: string,
  recipients: { mentioned: string[], inThread: string[] }
): Promise<void> {
  const mentioned = new Set(recipients.mentioned.filter(id => id !== actorId))
  const inThread = recipients.inThread.filter(id => id !== actorId && !mentioned.has(id))
  if (mentioned.size === 0 && inThread.length === 0) return
  const open = await meetingsUsersWhoCanOpen(tx, target, [...mentioned, ...inThread])
  if (!open || open.userIds.length === 0) return
  const allowed = new Set(open.userIds)
  const actor = await tx.selectFrom('users').select('display_name').where('id', '=', actorId).executeTakeFirst()
  const name = actor?.display_name || 'Someone'
  const link = `/meetings/${target.meetingId}?comment=${threadId}`
  await createNotification(tx, [
    ...[...mentioned].filter(id => allowed.has(id)).map(userId => ({
      userId,
      appId: 'meetings',
      title: `${name} mentioned you in a comment on meeting notes`,
      body: open.title,
      icon: 'i-lucide-message-square',
      link,
      actorId,
      email: 'immediate' as const
    })),
    ...inThread.filter(id => allowed.has(id)).map(userId => ({
      userId,
      appId: 'meetings',
      title: `${name} replied to a comment on meeting notes`,
      body: open.title,
      icon: 'i-lucide-message-square',
      link,
      actorId,
      email: 'immediate' as const
    }))
  ])
}

/** Starts a thread on selected text (`anchor`) or on the notes as a whole. */
export async function createMeetingsThread(
  tx: MeetingsTx,
  actor: Actor,
  meetingId: string,
  input: { body: string, anchor: MeetingsCommentAnchor | null }
): Promise<string> {
  const row = await tx
    .insertInto('meetings_comments')
    .values({
      meeting_id: meetingId,
      author_id: actor.userId,
      client_id: currentOauthClientId(),
      body: input.body,
      anchor_start: input.anchor?.start ?? null,
      anchor_end: input.anchor?.end ?? null,
      quote: input.anchor?.quote ?? null
    })
    .returning('id')
    .executeTakeFirstOrThrow()
  const target = { orgId: actor.orgId, meetingId }
  await notify(tx, target, row.id, actor.userId, { mentioned: recordsMentionedUserIds(input.body), inThread: [] })
  await changed(tx, target)
  return row.id
}

/** Anchors a new thread on the one place `quote` appears in the notes. */
export async function meetingsAnchorQuote(tx: MeetingsTx, target: MeetingsDocTarget, quote: string): Promise<MeetingsCommentAnchor> {
  const anchor = await withMeetingsNotesDoc(tx, target, doc => meetingsAnchorForQuote(doc.getXmlFragment(MEETINGS_DOC_FIELD), quote))
  if ('error' in anchor) throw createError({ statusCode: 400, statusMessage: anchor.error })
  return anchor
}

export async function replyToMeetingsThread(tx: MeetingsTx, actor: Actor, thread: CommentRow, body: string): Promise<string> {
  const row = await tx
    .insertInto('meetings_comments')
    .values({
      meeting_id: thread.meeting_id,
      thread_id: thread.id,
      author_id: actor.userId,
      client_id: currentOauthClientId(),
      body
    })
    .returning('id')
    .executeTakeFirstOrThrow()
  const earlier = await tx
    .selectFrom('meetings_comments')
    .select('author_id')
    .where(eb => eb.or([eb('id', '=', thread.id), eb('thread_id', '=', thread.id)]))
    .where('deleted_at', 'is', null)
    .execute()
  const target = { orgId: actor.orgId, meetingId: thread.meeting_id }
  await notify(tx, target, thread.id, actor.userId, {
    mentioned: recordsMentionedUserIds(body),
    inThread: earlier.map(r => r.author_id).filter((id): id is string => !!id)
  })
  await changed(tx, target)
  return row.id
}

export async function editMeetingsComment(tx: MeetingsTx, actor: Actor, row: CommentRow, body: string): Promise<void> {
  requireAuthor(row, actor, 'edit')
  if (body === row.body) return
  await tx
    .updateTable('meetings_comments')
    .set({ body, edited_at: sql`now()`, updated_at: sql`now()` })
    .where('id', '=', row.id)
    .execute()
  const before = new Set(recordsMentionedUserIds(row.body))
  const target = { orgId: actor.orgId, meetingId: row.meeting_id }
  await notify(tx, target, row.thread_id ?? row.id, actor.userId, {
    mentioned: recordsMentionedUserIds(body).filter(id => !before.has(id)),
    inThread: []
  })
  await changed(tx, target)
}

/**
 * Deletes a comment. A thread's first comment with replies under it leaves a
 * "Comment deleted" placeholder so the replies keep their place; without
 * replies the thread goes. Deleting the last reply under such a placeholder
 * takes the thread with it.
 */
export async function deleteMeetingsComment(tx: MeetingsTx, actor: Actor, row: CommentRow): Promise<void> {
  requireAuthor(row, actor, 'delete')
  const threadId = row.thread_id ?? row.id
  const replies = async () => Number((await tx
    .selectFrom('meetings_comments')
    .select(eb => eb.fn.countAll<string>().as('n'))
    .where('thread_id', '=', threadId)
    .executeTakeFirst())?.n ?? 0)

  if (!row.thread_id) {
    if (await replies() > 0) {
      await tx
        .updateTable('meetings_comments')
        .set({ body: '', deleted_at: sql`now()`, updated_at: sql`now()` })
        .where('id', '=', row.id)
        .execute()
    } else {
      await tx.deleteFrom('meetings_comments').where('id', '=', row.id).execute()
    }
  } else {
    await tx.deleteFrom('meetings_comments').where('id', '=', row.id).execute()
    if (await replies() === 0) {
      await tx.deleteFrom('meetings_comments').where('id', '=', threadId).where('deleted_at', 'is not', null).execute()
    }
  }
  await changed(tx, { orgId: actor.orgId, meetingId: row.meeting_id })
}

export async function setMeetingsThreadResolved(tx: MeetingsTx, actor: Actor, thread: CommentRow, resolved: boolean): Promise<void> {
  if (resolved === !!thread.resolved_at) return
  await tx
    .updateTable('meetings_comments')
    .set(resolved
      ? { resolved_at: sql`now()`, resolved_by: actor.userId, updated_at: sql`now()` }
      : { resolved_at: null, resolved_by: null, updated_at: sql`now()` })
    .where('id', '=', thread.id)
    .execute()
  await changed(tx, { orgId: actor.orgId, meetingId: thread.meeting_id })
}
