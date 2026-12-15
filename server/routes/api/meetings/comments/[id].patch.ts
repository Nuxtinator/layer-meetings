// PATCH /api/meetings/comments/:id  { body }
// Edits a comment; only its author can.
import { z } from 'zod'
import { withOrgPermission } from '#tenant/server'
import { logUpdate } from '#core/server/utils/activity-logger'
import { parseMeetingsBody, requireMeeting } from '../../../../utils/meetings-helpers'
import { editMeetingsComment, meetingsCommentBodyInput, requireMeetingsComment } from '../../../../utils/meetings-comments'

const Body = z.object({ body: meetingsCommentBodyInput }).strict()

export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, 'id') ?? ''
  const body = parseMeetingsBody(Body, await readBody(event))
  return await withOrgPermission(event, { appId: 'meetings' }, 'meetings.read', async (tx, ctx) => {
    const comment = await requireMeetingsComment(tx, id)
    await requireMeeting(tx, ctx, comment.meeting_id)
    await editMeetingsComment(tx, { userId: ctx.userId, orgId: ctx.orgId ?? null }, comment, body.body)
    logUpdate('meetings_comments', comment.id, ctx.userId)
    return { ok: true }
  })
})
