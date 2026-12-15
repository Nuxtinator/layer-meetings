// DELETE /api/meetings/comments/:id
// Deletes a comment; only its author can.
import { withOrgPermission } from '#tenant/server'
import { logDelete } from '#core/server/utils/activity-logger'
import { requireMeeting } from '../../../../utils/meetings-helpers'
import { deleteMeetingsComment, requireMeetingsComment } from '../../../../utils/meetings-comments'

export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, 'id') ?? ''
  return await withOrgPermission(event, { appId: 'meetings' }, 'meetings.read', async (tx, ctx) => {
    const comment = await requireMeetingsComment(tx, id)
    await requireMeeting(tx, ctx, comment.meeting_id)
    await deleteMeetingsComment(tx, { userId: ctx.userId, orgId: ctx.orgId ?? null }, comment)
    logDelete('meetings_comments', comment.id, ctx.userId)
    return { ok: true }
  })
})
