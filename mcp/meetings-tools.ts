// MCP tools for meetings. Registered by modules/meetings-mcp.ts only when the
// MCP layer is loaded.
//
// Every tool takes an optional `org` slug and runs inside `withOrgPermission`,
// the kernel the HTTP routes use, with the same rules: reads take
// `meetings.read`; creating a meeting takes `meetings.create`; changing one
// takes `meetings.read`, and for a private meeting also being its creator, a
// team member on it, or a meetings admin. A meeting's tasks are records `task` records, so adding them
// also needs the records task create permission. Deleting a meeting takes being
// its creator or a meetings admin.
import { z } from 'zod'
import { createError } from 'h3'
import { sql } from 'kysely'
import { defineMcpTool, mcpLog, type McpToolContext } from '#mcp-layer'
import { withOrgPermission, type TenantContext } from '#tenant/server'
import type { Permission } from '#core/app/utils/permissions'
import { applyFieldPatch, hydrateRecords, listRecords, requireTypePermission } from '#records/server'
import { MEETINGS_DEFAULT_VISIBILITY, MEETINGS_MAX_SUMMARY_CHARS } from '../app/utils/meetings-format'
import {
  isMeetingParticipant,
  loadMeetingsUsers,
  meetingsUserOrNull,
  meetingsUserOrUnknown,
  meetingsVisibleTo,
  requireMeeting,
  requireVisibilityChange,
  touchMeeting,
  type MeetingsTx
} from '../server/utils/meetings-helpers'
import { countMeetingTasks, MEETINGS_TASK_FIELD } from '../server/utils/meetings-tasks'
import { countMeetingFiles, deleteMeeting } from '../server/utils/meetings-delete'
import { MEETINGS_MAX_TAG_CHARS, MEETINGS_MAX_TAGS, meetingsTagsInput } from '../server/utils/meetings-tags'
import { meetingsSummaryInput } from '../server/utils/meetings-summary'
import { readMeetingsDocument, writeMeetingsDocument } from '../server/utils/meetings-documents'
import { MeetingsSectionError } from '../server/utils/meetings-markdown'
import {
  createMeetingsThread,
  listMeetingsThreads,
  meetingsAnchorQuote,
  meetingsCommentBodyInput,
  meetingsThreadOf,
  replyToMeetingsThread,
  requireMeetingsComment,
  setMeetingsThreadResolved
} from '../server/utils/meetings-comments'
import { MEETINGS_MAX_QUOTE_CHARS } from '../app/utils/meetings-comment-anchors'
import type { MeetingCommentThread } from '../app/utils/meetings-types'

const MAX_TRANSCRIPT_CHARS = 2_000_000
const MAX_NOTES_CHARS = 512 * 1024
const MAX_TASKS_LISTED = 100

const orgInput = z.string().min(1).max(64).optional()
  .describe('Org slug to operate in. Defaults to the X-Active-Org header sent by the client.')

const meetingIdInput = z.string().uuid().describe('Meeting id, from meetings_list.')

const userIdInput = z.string().uuid().describe('User id, from meetings_list_people.')

const startsAtInput = z.string().min(1).max(64)
  .describe('When the meeting starts, as an ISO 8601 date-time, e.g. "2026-11-10T15:00:00-06:00".')

const titleInput = z.string().trim().min(1).max(300)
const summaryInput = meetingsSummaryInput
  .describe(`One plain-text sentence (at most ${MEETINGS_MAX_SUMMARY_CHARS} characters) shown under the title in the meetings list, so people can tell meetings apart: the specific topics, decisions or outcomes, not the title or date again. null or an empty string clears it.`)
const locationInput = z.string().trim().max(500).nullable()
const visibilityInput = z.enum(['org', 'private'])
  .describe('"org": everyone in the org who can read meetings sees and edits it. "private": only its creator, its team members and meetings admins.')
const transcriptInput = z.string().max(MAX_TRANSCRIPT_CHARS).nullable()
  .describe('The meeting transcript as plain text. Replaces any transcript already there; null or an empty string clears it.')
const tagsInput = meetingsTagsInput
  .describe(`Short labels for the meeting, at most ${MEETINGS_MAX_TAGS}. Replaces the tags already there; an empty list clears them. Reuse tags already on other meetings (see meetings_list) rather than inventing new spellings.`)

function run<T>(
  ctx: McpToolContext,
  org: string | undefined,
  perm: Permission,
  fn: (tx: MeetingsTx, tenant: TenantContext) => Promise<T>
): Promise<T> {
  return withOrgPermission(ctx.event, { appId: 'meetings', org }, perm, fn)
}

// Dates become ISO strings so the payload is plain JSON.
function plain<T>(value: T): Record<string, unknown> {
  return JSON.parse(JSON.stringify(value)) as Record<string, unknown>
}

function text(message: string, structured: Record<string, unknown>) {
  return { content: [{ type: 'text' as const, text: message }], structuredContent: plain(structured) }
}

// A thread as the MCP shows it: who said what, without anchors or avatars.
function threadForMcp(t: MeetingCommentThread) {
  return {
    id: t.id,
    quote: t.quote,
    ...(t.anchor ? { text_removed: t.text_removed } : { on_whole_notes: true }),
    ...(t.resolved_at ? { resolved_at: t.resolved_at, resolved_by: t.resolved_by?.display_name ?? null } : {}),
    comments: t.comments.map(c => c.deleted
      ? { id: c.id, deleted: true }
      : { id: c.id, author: c.author?.display_name ?? 'Unknown user', body: c.body, created_at: c.created_at, ...(c.edited_at ? { edited: true } : {}) })
  }
}

function parseStartsAt(value: string): Date {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) {
    throw createError({ statusCode: 400, statusMessage: `starts_at is not a valid date-time: ${value}` })
  }
  return date
}

function cleanTranscript(value: string | null): string | null {
  return value?.trim() ? value : null
}

async function requireOrgMembers(tx: MeetingsTx, tenant: TenantContext, userIds: string[]): Promise<void> {
  if (!tenant.orgId || userIds.length === 0) return
  const rows = await tx
    .selectFrom('memberships')
    .select('user_id')
    .where('org_id', '=', tenant.orgId)
    .where('user_id', 'in', userIds)
    .execute()
  const members = new Set(rows.map(r => r.user_id))
  const missing = userIds.filter(id => !members.has(id))
  if (missing.length > 0) {
    throw createError({ statusCode: 400, statusMessage: `Not members of this organization: ${missing.join(', ')}` })
  }
}

// ─── Read tools ─────────────────────────────────────────────────────────────

export const listMeetingsTool = defineMcpTool({
  name: 'meetings_list',
  title: 'List Meetings',
  description: 'List the meetings you can see, newest first, optionally filtered by title or tag. Each has its id, time, one-line summary, tags, whether it has a transcript, and its participant and open-task counts. Call this to find a meeting before reading or changing it.',
  appId: 'meetings',
  scope: 'meetings.read',
  readOnly: true,
  input: z.object({
    org: orgInput,
    q: z.string().trim().max(200).optional().describe('Text the title contains (case-insensitive).'),
    tag: z.string().trim().min(1).max(MEETINGS_MAX_TAG_CHARS).optional().describe('Only meetings with this tag (case-insensitive).'),
    limit: z.number().int().min(1).max(200).optional().describe('At most this many meetings (default 50).')
  }).strict(),
  handler: async (input, ctx) => {
    return await run(ctx, input.org, 'meetings.read', async (tx, tenant) => {
      let query = tx
        .selectFrom('meetings as m')
        .select([
          'm.id', 'm.title', 'm.summary', 'm.starts_at', 'm.location', 'm.visibility', 'm.tags',
          sql<number>`(select count(*)::int from meetings_participants p where p.meeting_id = m.id)`.as('participants_count'),
          sql<boolean>`m.transcript is not null`.as('has_transcript')
        ])
        .where(meetingsVisibleTo(tenant))
      if (input.q) query = query.where('m.title', 'ilike', `%${input.q.replace(/[\\%_]/g, c => `\\${c}`)}%`)
      if (input.tag) query = query.where(sql<boolean>`exists (select 1 from unnest(m.tags) t where lower(t) = lower(${input.tag}))`)
      const rows = await query.orderBy('m.starts_at', 'desc').limit(input.limit ?? 50).execute()
      const tasks = await countMeetingTasks(tx, rows.map(r => r.id))
      const meetings = rows.map(r => ({ ...r, open_tasks: tasks.get(r.id)?.open ?? 0 }))
      return text(`${meetings.length} meeting(s).`, { meetings })
    })
  }
})

export const getMeetingTool = defineMcpTool({
  name: 'meetings_get',
  title: 'Get Meeting',
  description: 'Get one meeting: its details, whether you can edit it, its participants (with user ids for assigning tasks), its shared meeting notes as Markdown, its open comment threads, and its tasks. Comments are kept out of the notes: each thread has the text it was made on (`quote`; `text_removed` when that text has since been deleted, `on_whole_notes` when it is about the notes as a whole) and its comments in order. Resolved threads are only counted, unless include_resolved_comments is true. The transcript is left out unless include_transcript is true, since it can be long.',
  appId: 'meetings',
  scope: 'meetings.read',
  readOnly: true,
  input: z.object({
    org: orgInput,
    meeting_id: meetingIdInput,
    include_transcript: z.boolean().optional().describe('Include the full transcript text (default false).'),
    include_resolved_comments: z.boolean().optional().describe('Include resolved comment threads too (default false).')
  }).strict(),
  handler: async (input, ctx) => {
    return await run(ctx, input.org, 'meetings.read', async (tx, tenant) => {
      const { meeting, canEdit } = await requireMeeting(tx, tenant, input.meeting_id)
      const participants = await tx
        .selectFrom('meetings_participants')
        .select(['id', 'user_id', 'name', 'email'])
        .where('meeting_id', '=', meeting.id)
        .orderBy('created_at', 'asc')
        .execute()
      const users = await loadMeetingsUsers(tx, [meeting.created_by, ...participants.map(p => p.user_id)])
      const notes = await readMeetingsDocument(tx, { orgId: tenant.orgId ?? null, meetingId: meeting.id })
      const threads = await listMeetingsThreads(tx, { orgId: tenant.orgId ?? null, meetingId: meeting.id })
      const shownThreads = input.include_resolved_comments ? threads : threads.filter(t => !t.resolved_at)

      // Listing tasks needs records access the token may not carry; the
      // meeting itself is still returned without them.
      let tasks: unknown[] | null = null
      let tasksError: string | undefined
      try {
        const { items } = await listRecords(tx, tenant, 'task', {
          filters: { [MEETINGS_TASK_FIELD]: meeting.id },
          sort: 'created_at',
          dir: 'asc',
          limit: MAX_TASKS_LISTED
        })
        tasks = (await hydrateRecords(tx, tenant, 'task', items)).map(t => ({
          id: t.id,
          name: t.name,
          status: t.status,
          assignee: t.fields.assignee ?? null,
          due_date: t.fields.due_date ?? null
        }))
      } catch (err) {
        tasksError = (err as { statusMessage?: string, message?: string }).statusMessage ?? (err as Error).message
      }

      const transcript = meeting.transcript ?? null
      return text(`${meeting.title} (${meeting.id})`, {
        meeting: {
          id: meeting.id,
          title: meeting.title,
          summary: meeting.summary,
          starts_at: meeting.starts_at,
          location: meeting.location,
          visibility: meeting.visibility,
          tags: meeting.tags,
          created_by: meetingsUserOrUnknown(users, meeting.created_by),
          can_edit: canEdit,
          participants: participants.map((p) => {
            const user = meetingsUserOrNull(users, p.user_id)
            return user
              ? { participant_id: p.id, user_id: user.id, name: user.display_name }
              : { participant_id: p.id, user_id: null, name: p.name, email: p.email }
          }),
          notes_md: notes,
          comments: shownThreads.map(threadForMcp),
          resolved_comment_threads: threads.filter(t => t.resolved_at).length,
          transcript_chars: transcript?.length ?? 0,
          ...(input.include_transcript ? { transcript } : {}),
          tasks,
          ...(tasksError ? { tasks_error: tasksError } : {})
        }
      })
    })
  }
})

export const listPeopleTool = defineMcpTool({
  name: 'meetings_list_people',
  title: 'List Meeting People',
  description: 'List the people who can be added to a meeting or assigned its tasks (the org\'s members), with their user ids.',
  appId: 'meetings',
  scope: 'meetings.read',
  readOnly: true,
  input: z.object({ org: orgInput }).strict(),
  handler: async (input, ctx) => {
    return await run(ctx, input.org, 'meetings.read', async (tx, tenant) => {
      const query = tenant.orgId
        ? tx
            .selectFrom('memberships')
            .innerJoin('users', 'users.id', 'memberships.user_id')
            .select(['users.id', 'users.display_name'])
            .where('memberships.org_id', '=', tenant.orgId)
        : tx.selectFrom('users').select(['users.id', 'users.display_name'])
      const people = await query.orderBy('users.display_name', 'asc').execute()
      return text(`${people.length} people.`, { people })
    })
  }
})

// ─── Write tools ────────────────────────────────────────────────────────────

export const createMeetingTool = defineMcpTool({
  name: 'meetings_create',
  title: 'Create Meeting',
  description: `Create a meeting, optionally with its summary, team members, outside guests and transcript in the same call. You are added as its first team member. Visibility defaults to "${MEETINGS_DEFAULT_VISIBILITY}". Check meetings_list first so you don't create a duplicate.`,
  appId: 'meetings',
  scope: 'meetings.create',
  input: z.object({
    org: orgInput,
    title: titleInput,
    summary: summaryInput.optional(),
    starts_at: startsAtInput,
    location: locationInput.optional(),
    visibility: visibilityInput.optional(),
    participant_user_ids: z.array(userIdInput).max(100).optional().describe('Team members on the meeting (user ids from meetings_list_people). Team members can edit the meeting even when it is private.'),
    guests: z.array(z.object({
      name: z.string().trim().min(1).max(200),
      email: z.string().trim().email().max(320).optional()
    }).strict()).max(100).optional().describe('People outside the team.'),
    transcript: transcriptInput.optional(),
    tags: tagsInput.optional()
  }).strict(),
  handler: async (input, ctx) => {
    return await run(ctx, input.org, 'meetings.create', async (tx, tenant) => {
      const memberIds = [...new Set(input.participant_user_ids ?? [])].filter(id => id !== tenant.userId)
      await requireOrgMembers(tx, tenant, memberIds)

      const meeting = await tx
        .insertInto('meetings')
        .values({
          title: input.title,
          summary: input.summary ?? null,
          starts_at: parseStartsAt(input.starts_at),
          location: input.location || null,
          visibility: input.visibility ?? MEETINGS_DEFAULT_VISIBILITY,
          transcript: cleanTranscript(input.transcript ?? null),
          tags: input.tags ?? [],
          created_by: tenant.userId
        })
        .returning(['id', 'title', 'starts_at', 'visibility'])
        .executeTakeFirstOrThrow()

      const participants = [
        { meeting_id: meeting.id, user_id: tenant.userId },
        ...memberIds.map(user_id => ({ meeting_id: meeting.id, user_id })),
        ...(input.guests ?? []).map(g => ({ meeting_id: meeting.id, name: g.name, email: g.email || null }))
      ]
      await tx.insertInto('meetings_participants').values(participants).execute()

      await mcpLog('CREATE', 'meetings', meeting.id, ctx, { title: meeting.title }, tx)
      return text(`Created meeting "${meeting.title}" (${meeting.id}) with ${participants.length} participant(s).`, { meeting })
    })
  }
})

export const updateMeetingTool = defineMcpTool({
  name: 'meetings_update',
  title: 'Update Meeting',
  description: 'Change a meeting\'s title, summary, time, location, visibility, tags or transcript. Only the fields you pass change; a transcript or tag list you pass replaces the one there. Requires being able to edit the meeting; changing visibility requires being its creator or a meetings admin.',
  appId: 'meetings',
  scope: 'meetings.read',
  input: z.object({
    org: orgInput,
    meeting_id: meetingIdInput,
    title: titleInput.optional(),
    summary: summaryInput.optional(),
    starts_at: startsAtInput.optional(),
    location: locationInput.optional(),
    visibility: visibilityInput.optional(),
    transcript: transcriptInput.optional(),
    tags: tagsInput.optional()
  }).strict(),
  handler: async ({ org, meeting_id, ...fields }, ctx) => {
    return await run(ctx, org, 'meetings.read', async (tx, tenant) => {
      const access = await requireMeeting(tx, tenant, meeting_id, 'edit')
      requireVisibilityChange(access, fields.visibility)

      const updates: Record<string, unknown> = {}
      if (fields.title !== undefined) updates.title = fields.title
      if (fields.summary !== undefined) updates.summary = fields.summary
      if (fields.starts_at !== undefined) updates.starts_at = parseStartsAt(fields.starts_at)
      if (fields.location !== undefined) updates.location = fields.location || null
      if (fields.visibility !== undefined) updates.visibility = fields.visibility
      if (fields.transcript !== undefined) updates.transcript = cleanTranscript(fields.transcript)
      if (fields.tags !== undefined) updates.tags = fields.tags
      const changed = Object.keys(updates)
      if (changed.length === 0) throw createError({ statusCode: 400, statusMessage: 'No fields to update' })
      updates.updated_at = sql`now()`

      await tx.updateTable('meetings').set(updates).where('id', '=', meeting_id).execute()
      await mcpLog('UPDATE', 'meetings', meeting_id, ctx, { fields: changed }, tx)
      return text(`Updated ${changed.join(', ')}.`, { meeting_id, changed })
    })
  }
})

export const deleteMeetingTool = defineMcpTool({
  name: 'meetings_delete',
  title: 'Delete Meeting',
  description: 'Delete a meeting with its notes, tasks, transcript and files, for everyone. It cannot be undone. Only the meeting\'s creator and meetings admins can delete it. Without confirm: true nothing is deleted: the call says what would be deleted, so you can ask the user, then call again with confirm: true.',
  appId: 'meetings',
  scope: 'meetings.read',
  destructive: true,
  input: z.object({
    org: orgInput,
    meeting_id: meetingIdInput,
    confirm: z.boolean().optional().describe('Set to true, after the user agreed, to delete the meeting.')
  }).strict(),
  handler: async (input, ctx) => {
    return await run(ctx, input.org, 'meetings.read', async (tx, tenant) => {
      const { meeting, canDelete } = await requireMeeting(tx, tenant, input.meeting_id)
      if (!canDelete) throw createError({ statusCode: 403, statusMessage: 'Only the creator and meetings admins can delete this meeting' })

      if (!input.confirm) {
        const tasks = (await countMeetingTasks(tx, [meeting.id])).get(meeting.id)?.total ?? 0
        const files = await countMeetingFiles(tx, meeting.id)
        const taskText = tasks === 0 ? '' : tasks === 1 ? ', its task' : `, its ${tasks} tasks`
        const fileText = files === 0 ? 'files' : files === 1 ? 'its file' : `its ${files} files`
        return text(
          `Not deleted. Deleting "${meeting.title}" deletes its notes${taskText}, transcript and ${fileText} for everyone. Ask the user, then call again with confirm: true.`,
          { meeting_id: meeting.id, title: meeting.title, deleted: false, tasks, files }
        )
      }

      await deleteMeeting(tx, meeting.id)
      await mcpLog('DELETE', 'meetings', meeting.id, ctx, { title: meeting.title }, tx)
      return text(`Deleted meeting "${meeting.title}".`, { meeting_id: meeting.id, title: meeting.title, deleted: true })
    })
  }
})

export const addParticipantsTool = defineMcpTool({
  name: 'meetings_add_participants',
  title: 'Add Meeting Participants',
  description: 'Add team members (user ids from meetings_list_people) and outside guests to a meeting. People already on it are skipped. Requires being able to edit the meeting.',
  appId: 'meetings',
  scope: 'meetings.read',
  input: z.object({
    org: orgInput,
    meeting_id: meetingIdInput,
    user_ids: z.array(userIdInput).max(100).optional(),
    guests: z.array(z.object({
      name: z.string().trim().min(1).max(200),
      email: z.string().trim().email().max(320).optional()
    }).strict()).max(100).optional()
  }).strict(),
  handler: async (input, ctx) => {
    return await run(ctx, input.org, 'meetings.read', async (tx, tenant) => {
      await requireMeeting(tx, tenant, input.meeting_id, 'edit')
      const requested = [...new Set(input.user_ids ?? [])]
      await requireOrgMembers(tx, tenant, requested)

      const userIds: string[] = []
      for (const id of requested) {
        if (!(await isMeetingParticipant(tx, input.meeting_id, id))) userIds.push(id)
      }
      const rows = [
        ...userIds.map(user_id => ({ meeting_id: input.meeting_id, user_id })),
        ...(input.guests ?? []).map(g => ({ meeting_id: input.meeting_id, name: g.name, email: g.email || null }))
      ]
      if (rows.length === 0) return text('Everyone given is already on the meeting.', { added: 0 })

      await tx.insertInto('meetings_participants').values(rows).execute()
      await touchMeeting(tx, input.meeting_id)
      await mcpLog('CREATE', 'meetings_participants', input.meeting_id, ctx, { added: rows.length }, tx)
      return text(`Added ${rows.length} participant(s).`, { added: rows.length })
    })
  }
})

export const writeNotesTool = defineMcpTool({
  name: 'meetings_write_notes',
  title: 'Write Meeting Notes',
  description: 'Write Markdown into a meeting\'s shared meeting notes, the one document everyone on the meeting edits together. mode "append" (the default) adds it after what is there; "replace" overwrites the whole document; "section" replaces only what is under one heading (pass `heading`; up to the next heading of the same or a higher level), leaving the rest, and edits people are making there, alone. Prefer "section" to revise part of notes others may be editing: "replace" overwrites changes made since you last read them. Anyone with the notes open sees the change live. Headings, bold, italic, lists, links, quotes and code are kept, and so are highlights and text colors: ==text== highlights in yellow, =={red}text== in another color, {red}text{/red} colors the text (colors: yellow, red, teal, green, purple). Checklists are kept (- [ ] open, - [x] done), and so are tables (GFM pipe tables; a cell holds one line). An image becomes a link to it. Every heading can be collapsed in the app, folding what is under it, so to make a collapsible section write a heading over it. Anything else the notes cannot hold, such as raw HTML (including <details>), is kept as its plain text. Mention a person with [@ id="<user id>" label="Name"] (ids from meetings_list_people): they are told, in the app and by email, the first time the notes mention them. Link a card with [@ char="#" id="<type key>/<record id>" label="Card name"]. Returns the notes as they now read. If meetings_get shows the meeting has no summary, set one with meetings_update after writing the notes. Requires being able to edit the meeting.',
  appId: 'meetings',
  scope: 'meetings.read',
  input: z.object({
    org: orgInput,
    meeting_id: meetingIdInput,
    markdown: z.string().min(1).max(MAX_NOTES_CHARS),
    mode: z.enum(['append', 'replace', 'section']).optional().describe('"append" (default), "replace", or "section" (replace what is under `heading`).'),
    heading: z.string().min(1).max(500).optional().describe('With mode "section": the heading whose content to replace, e.g. "Deliverables" (case and leading #s ignored).')
  }).strict(),
  handler: async (input, ctx) => {
    const mode = input.mode ?? 'append'
    if (mode === 'section' && !input.heading) throw createError({ statusCode: 400, statusMessage: 'mode "section" needs a heading' })
    if (mode !== 'section' && input.heading) throw createError({ statusCode: 400, statusMessage: 'heading goes with mode "section"' })
    const target = await run(ctx, input.org, 'meetings.read', async (tx, tenant) => {
      await requireMeeting(tx, tenant, input.meeting_id, 'edit')
      return { orgId: tenant.orgId ?? null, meetingId: input.meeting_id }
    })
    let written: Awaited<ReturnType<typeof writeMeetingsDocument>>
    try {
      written = await writeMeetingsDocument(target, ctx.auth.userId, input.markdown, mode === 'section' ? { section: input.heading! } : mode)
    } catch (e) {
      if (e instanceof MeetingsSectionError) throw createError({ statusCode: 400, statusMessage: e.message })
      throw e
    }
    await mcpLog('UPDATE', 'meetings_documents', input.meeting_id, ctx, { mode, chars: input.markdown.length })
    const { notes, section } = written
    const message = section
      ? `Replaced the section "${section.heading}" (${section.removed} block${section.removed === 1 ? '' : 's'} out, ${section.added} in). The rest of the notes is unchanged.`
      : `${mode === 'append' ? 'Appended to' : 'Replaced'} the meeting notes.`
    return text(message, { meeting_id: input.meeting_id, mode, ...(section ? { section } : {}), notes_md: notes })
  }
})

const commentBodyInput = meetingsCommentBodyInput
  .describe('The comment as Markdown. Mention a person with [@ id="<user id>" label="Name"] (ids from meetings_list_people) to tell them, in the app and by email; link a card with [@ char="#" id="<type key>/<record id>" label="Card name"].')

const commentIdInput = z.string().uuid().describe('A comment or thread id, from the comments in meetings_get.')

export const addCommentTool = defineMcpTool({
  name: 'meetings_add_comment',
  title: 'Comment on Meeting Notes',
  description: 'Start a comment thread on a meeting\'s shared notes, to ask a question or suggest a change without editing the notes themselves. Pass `quote` to comment on that text: it must appear exactly once in the notes, quoted as it reads (no Markdown formatting) from within one paragraph, heading or list item; quote more of the line if it appears more than once. Without `quote` the comment is about the notes as a whole. Anyone with the notes open sees it at once; people it mentions are told. Check meetings_get first: if an open thread already covers it, reply there with meetings_reply_comment instead. Requires being able to open the meeting.',
  appId: 'meetings',
  scope: 'meetings.read',
  input: z.object({
    org: orgInput,
    meeting_id: meetingIdInput,
    body: commentBodyInput,
    quote: z.string().trim().min(1).max(MEETINGS_MAX_QUOTE_CHARS).optional().describe('The text in the notes to comment on, exactly as it reads.')
  }).strict(),
  handler: async (input, ctx) => {
    return await run(ctx, input.org, 'meetings.read', async (tx, tenant) => {
      await requireMeeting(tx, tenant, input.meeting_id)
      const target = { orgId: tenant.orgId ?? null, meetingId: input.meeting_id }
      const anchor = input.quote ? await meetingsAnchorQuote(tx, target, input.quote) : null
      const id = await createMeetingsThread(tx, { userId: tenant.userId, orgId: target.orgId }, input.meeting_id, { body: input.body, anchor })
      await mcpLog('CREATE', 'meetings_comments', id, ctx, { meeting_id: input.meeting_id, anchored: !!anchor }, tx)
      return text(anchor ? `Commented on "${anchor.quote}".` : 'Commented on the notes.', { meeting_id: input.meeting_id, thread_id: id })
    })
  }
})

export const replyCommentTool = defineMcpTool({
  name: 'meetings_reply_comment',
  title: 'Reply to Meeting Notes Comment',
  description: 'Reply to a comment thread on a meeting\'s shared notes (thread or comment ids from meetings_get). Everyone already in the thread is told, and so is anyone the reply mentions. Requires being able to open the meeting.',
  appId: 'meetings',
  scope: 'meetings.read',
  input: z.object({
    org: orgInput,
    comment_id: commentIdInput,
    body: commentBodyInput
  }).strict(),
  handler: async (input, ctx) => {
    return await run(ctx, input.org, 'meetings.read', async (tx, tenant) => {
      const thread = await meetingsThreadOf(tx, await requireMeetingsComment(tx, input.comment_id))
      await requireMeeting(tx, tenant, thread.meeting_id)
      const id = await replyToMeetingsThread(tx, { userId: tenant.userId, orgId: tenant.orgId ?? null }, thread, input.body)
      await mcpLog('CREATE', 'meetings_comments', id, ctx, { thread_id: thread.id }, tx)
      return text('Replied.', { meeting_id: thread.meeting_id, thread_id: thread.id, comment_id: id })
    })
  }
})

export const resolveCommentTool = defineMcpTool({
  name: 'meetings_resolve_comment',
  title: 'Resolve Meeting Notes Comment',
  description: 'Resolve a comment thread on a meeting\'s shared notes once it has been dealt with, or reopen a resolved one (resolved: false). A resolved thread is hidden from the notes but kept, and anyone can reopen it. Requires being able to open the meeting.',
  appId: 'meetings',
  scope: 'meetings.read',
  input: z.object({
    org: orgInput,
    comment_id: commentIdInput,
    resolved: z.boolean().optional().describe('true (default) resolves the thread; false reopens it.')
  }).strict(),
  handler: async (input, ctx) => {
    const resolved = input.resolved ?? true
    return await run(ctx, input.org, 'meetings.read', async (tx, tenant) => {
      const thread = await meetingsThreadOf(tx, await requireMeetingsComment(tx, input.comment_id))
      await requireMeeting(tx, tenant, thread.meeting_id)
      await setMeetingsThreadResolved(tx, { userId: tenant.userId, orgId: tenant.orgId ?? null }, thread, resolved)
      await mcpLog('UPDATE', 'meetings_comments', thread.id, ctx, { resolved }, tx)
      return text(resolved ? 'Resolved the thread.' : 'Reopened the thread.', { meeting_id: thread.meeting_id, thread_id: thread.id, resolved })
    })
  }
})

const shareInput = z.boolean().optional().describe('Set true to assign someone who can\'t see the task yet; doing so shares it with them. Without it the call is refused and names those people, so confirm with the user first.')

export const addTasksTool = defineMcpTool({
  name: 'meetings_add_tasks',
  title: 'Add Meeting Tasks',
  description: 'Create tasks that came out of a meeting, all in one call. Each task is a records `task` linked to the meeting, so it shows on the meeting and in everyone\'s task views; its assignee is told in the app and by email. Name each task as one short imperative sentence. Assignees are user ids from meetings_get participants or meetings_list_people. Requires being able to edit the meeting and to create tasks.',
  appId: 'meetings',
  scope: 'meetings.read',
  input: z.object({
    org: orgInput,
    meeting_id: meetingIdInput,
    tasks: z.array(z.object({
      name: z.string().trim().min(1).max(1000),
      assignee_user_id: userIdInput.optional(),
      due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('YYYY-MM-DD')
    }).strict()).min(1).max(50),
    share: shareInput
  }).strict(),
  handler: async (input, ctx) => {
    return await run(ctx, input.org, 'meetings.read', async (tx, tenant) => {
      await requireMeeting(tx, tenant, input.meeting_id, 'edit')
      await requireTypePermission(tx, tenant, 'task', 'create')

      const created: { id: string, name: string, assignee: string | null, due_date: string | null }[] = []
      for (const task of input.tasks) {
        const fields: Record<string, unknown> = { name: task.name, [MEETINGS_TASK_FIELD]: input.meeting_id }
        if (task.assignee_user_id) fields.assignee = task.assignee_user_id
        if (task.due_date) fields.due_date = task.due_date
        const record = await applyFieldPatch(tx, tenant, 'task', null, fields, {
          sharing: input.share ? 'confirmed' : 'ask'
        })
        created.push({ id: record.id, name: record.name, assignee: task.assignee_user_id ?? null, due_date: task.due_date ?? null })
      }
      await touchMeeting(tx, input.meeting_id)
      await mcpLog('CREATE', 'records_entries', input.meeting_id, ctx, { tasks: created.map(t => t.id) }, tx)
      return text(`Created ${created.length} task(s).`, { meeting_id: input.meeting_id, tasks: created })
    })
  }
})

export const meetingsMcpTools = [
  listMeetingsTool,
  getMeetingTool,
  listPeopleTool,
  createMeetingTool,
  updateMeetingTool,
  deleteMeetingTool,
  addParticipantsTool,
  writeNotesTool,
  addCommentTool,
  replyCommentTool,
  resolveCommentTool,
  addTasksTool
]
