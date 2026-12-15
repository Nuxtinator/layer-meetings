// GET /api/meetings/meetings/:id/comments
// The comment threads on the meeting's shared notes, resolved ones included.
import { withOrgPermission } from '#tenant/server'
import { requireMeeting, requireMeetingsId } from '../../../../../utils/meetings-helpers'
import { listMeetingsThreads } from '../../../../../utils/meetings-comments'

export default defineEventHandler(async (event) => {
  const id = requireMeetingsId(event)
  return await withOrgPermission(event, { appId: 'meetings' }, 'meetings.read', async (tx, ctx) => {
    await requireMeeting(tx, ctx, id)
    return { threads: await listMeetingsThreads(tx, { orgId: ctx.orgId ?? null, meetingId: id }) }
  })
})
