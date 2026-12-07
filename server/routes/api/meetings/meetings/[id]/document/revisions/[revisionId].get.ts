// GET /api/meetings/meetings/:id/document/revisions/:revisionId
// One version of the shared notes, as Markdown.
import { withOrgPermission } from '#tenant/server'
import { requireMeeting, requireMeetingsId } from '../../../../../../../utils/meetings-helpers'
import { requireMeetingsRevisionId } from '../../../../../../../utils/meetings-document-revisions'

export default defineEventHandler(async (event) => {
  const id = requireMeetingsId(event)
  const revisionId = requireMeetingsRevisionId(event)
  return await withOrgPermission(event, { appId: 'meetings' }, 'meetings.read', async (tx, ctx) => {
    await requireMeeting(tx, ctx, id)
    const revision = await tx
      .selectFrom('meetings_document_revisions')
      .select(['id', 'body_md', 'created_at', 'updated_at'])
      .where('id', '=', revisionId)
      .where('meeting_id', '=', id)
      .executeTakeFirst()
    if (!revision) throw createError({ statusCode: 404, statusMessage: 'Version not found' })
    return { revision }
  })
})
