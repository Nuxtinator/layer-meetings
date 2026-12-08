import { deleteFromS3 } from '#core/server/utils/storage'
import type { MeetingsTx } from './meetings-helpers'
import { deleteMeetingTasks } from './meetings-tasks'

/**
 * Deletes a meeting and its tasks; participants, notes and file rows cascade.
 * Stored files are removed last, and a file that fails to delete is logged
 * rather than failing the delete. Callers check the caller may delete it.
 */
export async function deleteMeeting(tx: MeetingsTx, meetingId: string): Promise<void> {
  const files = await tx.selectFrom('meetings_attachments').select('storage_key').where('meeting_id', '=', meetingId).execute()
  await deleteMeetingTasks(tx, meetingId)
  await tx.deleteFrom('meetings').where('id', '=', meetingId).execute()
  for (const f of files) {
    try {
      await deleteFromS3(f.storage_key)
    } catch (e) {
      console.error('[meetings] failed to delete object', f.storage_key, e)
    }
  }
}

/** Counts a meeting's attached files. */
export async function countMeetingFiles(tx: MeetingsTx, meetingId: string): Promise<number> {
  const row = await tx
    .selectFrom('meetings_attachments')
    .select(eb => eb.fn.countAll<string>().as('n'))
    .where('meeting_id', '=', meetingId)
    .executeTakeFirst()
  return Number(row?.n ?? 0)
}
