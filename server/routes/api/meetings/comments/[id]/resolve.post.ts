// POST /api/meetings/comments/:id/resolve  { resolved }
// Resolves (true) or reopens (false) the thread the comment belongs to.
import { z } from 'zod'
import { withOrgPermission } from '#tenant/server'
import { logUpdate } from '#core/server/utils/activity-logger'
import { parseMeetingsBody, requireMeeting } from '../../../../../utils/meetings-helpers'
import { meetingsThreadOf, requireMeetingsComment, setMeetingsThreadResolved } from '../../../../../utils/meetings-comments'

const Body = z.object({ resolved: z.boolean() }).strict()

export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, 'id') ?? ''
  const body = parseMeetingsBody(Body, await readBody(event))
  return await withOrgPermission(event, { appId: 'meetings' }, 'meetings.read', async (tx, ctx) => {
    const thread = await meetingsThreadOf(tx, await requireMeetingsComment(tx, id))
    await requireMeeting(tx, ctx, thread.meeting_id)
    await setMeetingsThreadResolved(tx, { userId: ctx.userId, orgId: ctx.orgId ?? null }, thread, body.resolved)
    logUpdate('meetings_comments', thread.id, ctx.userId, { resolved: body.resolved })
    return { ok: true }
  })
})
