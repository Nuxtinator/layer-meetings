// GET /api/meetings/meetings/:id/document/revisions
// The shared notes' versions, newest first. The newest is the notes as they
// are now. Anyone who can see the meeting can read them.
import { withOrgPermission } from '#tenant/server'
import { loadMeetingsUsers, meetingsUserOrUnknown, requireMeeting, requireMeetingsId } from '../../../../../../../utils/meetings-helpers'

const MAX_REVISIONS = 500

export default defineEventHandler(async (event) => {
  const id = requireMeetingsId(event)
  return await withOrgPermission(event, { appId: 'meetings' }, 'meetings.read', async (tx, ctx) => {
    await requireMeeting(tx, ctx, id)

    const rows = await tx
      .selectFrom('meetings_document_revisions as r')
      .leftJoin('meetings_document_revisions as src', 'src.id', 'r.restored_from')
      .select(['r.id', 'r.edited_by', 'r.restored_from', 'src.updated_at as restored_from_at', 'r.created_at', 'r.updated_at'])
      .where('r.meeting_id', '=', id)
      .orderBy('r.created_at', 'desc')
      .limit(MAX_REVISIONS)
      .execute()

    const users = await loadMeetingsUsers(tx, rows.flatMap(r => r.edited_by))
    return {
      revisions: rows.map(r => ({
        id: r.id,
        edited_by: r.edited_by.map(u => meetingsUserOrUnknown(users, u)),
        restored_from: r.restored_from && r.restored_from_at ? { id: r.restored_from, updated_at: r.restored_from_at } : null,
        created_at: r.created_at,
        updated_at: r.updated_at
      }))
    }
  })
})
