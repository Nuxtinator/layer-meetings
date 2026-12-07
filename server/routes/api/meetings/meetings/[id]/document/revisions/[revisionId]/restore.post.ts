// POST /api/meetings/meetings/:id/document/revisions/:revisionId/restore
// Replaces the shared notes with an earlier version, live for everyone who
// has them open. The notes as they were stay in the history.
import { withOrgPermission } from '#tenant/server'
import { logUpdate } from '#core/server/utils/activity-logger'
import { requireMeeting, requireMeetingsId } from '../../../../../../../../utils/meetings-helpers'
import { requireMeetingsRevisionId } from '../../../../../../../../utils/meetings-document-revisions'
import { writeMeetingsDocument } from '../../../../../../../../utils/meetings-documents'

export default defineEventHandler(async (event) => {
  const id = requireMeetingsId(event)
  const revisionId = requireMeetingsRevisionId(event)
  const { target, userId, markdown } = await withOrgPermission(event, { appId: 'meetings' }, 'meetings.read', async (tx, ctx) => {
    await requireMeeting(tx, ctx, id, 'edit')
    const revision = await tx
      .selectFrom('meetings_document_revisions')
      .select('body_md')
      .where('id', '=', revisionId)
      .where('meeting_id', '=', id)
      .executeTakeFirst()
    if (!revision) throw createError({ statusCode: 404, statusMessage: 'Version not found' })
    return { target: { orgId: ctx.orgId ?? null, meetingId: id }, userId: ctx.userId, markdown: revision.body_md }
  })

  await writeMeetingsDocument(target, userId, markdown, 'replace', { restoredFrom: revisionId })
  logUpdate('meetings_documents', id, userId, { restored_from: revisionId })
  return { ok: true }
})
