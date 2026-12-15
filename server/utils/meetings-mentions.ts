// People mentioned in a meeting's shared notes (`[@ id="<user id>" …]`, typed
// with "@" in the editor or written through the MCP) are told, in the app and
// by email, when a save first adds them. Only people who can open the meeting
// are told: its participants and creator, and for an org-wide meeting every
// member of the org. A mention shares nothing, and a notice would give away
// the meeting's title.
import { createNotification } from '#core/server/utils/notifications'
import { recordsMentionedUserIds } from '#records/server'
import type { MeetingsTx } from './meetings-helpers'

/** The people a notes Markdown mentions, as a set of user ids. */
export function meetingsMentionedUserIds(markdown: string): Set<string> {
  return new Set(recordsMentionedUserIds(markdown))
}

export async function notifyMeetingsMentions(
  tx: MeetingsTx,
  target: { orgId: string | null, meetingId: string },
  actorId: string | null,
  userIds: string[]
): Promise<void> {
  const ids = userIds.filter(id => id !== actorId)
  if (ids.length === 0) return
  const open = await meetingsUsersWhoCanOpen(tx, target, ids)
  if (!open || open.userIds.length === 0) return

  const actor = actorId
    ? await tx.selectFrom('users').select('display_name').where('id', '=', actorId).executeTakeFirst()
    : undefined
  await createNotification(tx, open.userIds.map(userId => ({
    userId,
    appId: 'meetings',
    title: `${actor?.display_name || 'Someone'} mentioned you in meeting notes`,
    body: open.title,
    icon: 'i-lucide-at-sign',
    link: `/meetings/${target.meetingId}`,
    actorId,
    email: 'immediate' as const
  })))
}

/**
 * Which of `userIds` can open the meeting, so a notice gives nothing away to
 * anyone else: its participants and creator, and for an org-wide meeting every
 * member of the org. Null when the meeting is gone.
 */
export async function meetingsUsersWhoCanOpen(
  tx: MeetingsTx,
  target: { orgId: string | null, meetingId: string },
  userIds: string[]
): Promise<{ title: string, userIds: string[] } | null> {
  const meeting = await tx
    .selectFrom('meetings')
    .select(['title', 'visibility', 'created_by'])
    .where('id', '=', target.meetingId)
    .executeTakeFirst()
  if (!meeting) return null
  const ids = [...new Set(userIds)]
  if (ids.length === 0) return { title: meeting.title, userIds: [] }

  const allowed = new Set<string>()
  if (meeting.created_by) allowed.add(meeting.created_by)
  const participants = await tx
    .selectFrom('meetings_participants')
    .select('user_id')
    .where('meeting_id', '=', target.meetingId)
    .where('user_id', 'in', ids)
    .execute()
  for (const p of participants) if (p.user_id) allowed.add(p.user_id)
  if (meeting.visibility === 'org') {
    const members = target.orgId
      ? await tx.selectFrom('memberships').select('user_id').where('org_id', '=', target.orgId).where('user_id', 'in', ids).execute()
      : await tx.selectFrom('users').select('id as user_id').where('id', 'in', ids).execute()
    for (const m of members) allowed.add(m.user_id)
  }
  return { title: meeting.title, userIds: ids.filter(id => allowed.has(id)) }
}
