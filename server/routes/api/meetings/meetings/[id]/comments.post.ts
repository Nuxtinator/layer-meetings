// POST /api/meetings/meetings/:id/comments  { body, anchor?: { start, end, quote } }
// Starts a comment thread on selected text in the shared notes, or with no
// anchor on the notes as a whole.
import { z } from 'zod'
import { withOrgPermission } from '#tenant/server'
import { logCreate } from '#core/server/utils/activity-logger'
import { parseMeetingsBody, requireMeeting, requireMeetingsId } from '../../../../../utils/meetings-helpers'
import { createMeetingsThread, meetingsCommentAnchorInput, meetingsCommentBodyInput } from '../../../../../utils/meetings-comments'

const Body = z.object({
  body: meetingsCommentBodyInput,
  anchor: meetingsCommentAnchorInput.nullable().optional()
}).strict()

export default defineEventHandler(async (event) => {
  const id = requireMeetingsId(event)
  const body = parseMeetingsBody(Body, await readBody(event))
  return await withOrgPermission(event, { appId: 'meetings' }, 'meetings.read', async (tx, ctx) => {
    await requireMeeting(tx, ctx, id)
    const threadId = await createMeetingsThread(tx, { userId: ctx.userId, orgId: ctx.orgId ?? null }, id, {
      body: body.body,
      anchor: body.anchor ?? null
    })
    logCreate('meetings_comments', threadId, ctx.userId)
    return { id: threadId }
  })
})
