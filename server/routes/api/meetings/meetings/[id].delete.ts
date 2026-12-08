// DELETE /api/meetings/meetings/:id — deletes the meeting's tasks, cascades
// to participants, notes and file rows, then removes the stored files.
import { withOrgPermission } from '#tenant/server'
import { logDelete } from '#core/server/utils/activity-logger'
import { requireMeeting, requireMeetingsId } from '../../../../utils/meetings-helpers'
import { deleteMeeting } from '../../../../utils/meetings-delete'

export default defineEventHandler(async (event) => {
  const id = requireMeetingsId(event)
  return await withOrgPermission(event, { appId: 'meetings' }, 'meetings.read', async (tx, ctx) => {
    const { canDelete } = await requireMeeting(tx, ctx, id)
    if (!canDelete) throw createError({ statusCode: 403, statusMessage: 'Only the creator can delete this meeting' })

    await deleteMeeting(tx, id)
    logDelete('meetings', id, ctx.userId)
    return { ok: true }
  })
})
