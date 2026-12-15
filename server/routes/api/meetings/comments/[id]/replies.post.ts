// POST /api/meetings/comments/:id/replies  { body }
// Replies to the thread the comment belongs to.
import { z } from 'zod'
import { withOrgPermission } from '#tenant/server'
import { logCreate } from '#core/server/utils/activity-logger'
import { parseMeetingsBody, requireMeeting } from '../../../../../utils/meetings-helpers'
import { meetingsCommentBodyInput, meetingsThreadOf, replyToMeetingsThread, requireMeetingsComment } from '../../../../../utils/meetings-comments'

const Body = z.object({ body: meetingsCommentBodyInput }).strict()

export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, 'id') ?? ''
  const body = parseMeetingsBody(Body, await readBody(event))
  return await withOrgPermission(event, { appId: 'meetings' }, 'meetings.read', async (tx, ctx) => {
    const thread = await meetingsThreadOf(tx, await requireMeetingsComment(tx, id))
    await requireMeeting(tx, ctx, thread.meeting_id)
    const replyId = await replyToMeetingsThread(tx, { userId: ctx.userId, orgId: ctx.orgId ?? null }, thread, body.body)
    logCreate('meetings_comments', replyId, ctx.userId)
    return { id: replyId }
  })
})
