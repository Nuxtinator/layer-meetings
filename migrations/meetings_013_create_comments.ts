import type { Kysely } from 'kysely'
import { sql } from 'kysely'

// Comments on a meeting's shared notes, kept out of the notes themselves. A
// row with no thread_id starts a thread; its replies point at it. A thread
// started on selected text stores where that text sits as two encoded Yjs
// relative positions (anchor_start, anchor_end) plus the text as it read; one
// with no anchor is about the notes as a whole. Resolving, and the placeholder
// left when a starter with replies is deleted, are on the starting row.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('meetings_comments')
    .addColumn('id', 'uuid', col => col.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('meeting_id', 'uuid', col => col.notNull().references('meetings.id').onDelete('cascade'))
    .addColumn('thread_id', 'uuid', col => col.references('meetings_comments.id').onDelete('cascade'))
    .addColumn('author_id', 'uuid', col => col.references('users.id').onDelete('set null'))
    .addColumn('client_id', 'text')
    .addColumn('body', 'text', col => col.notNull())
    .addColumn('anchor_start', 'text')
    .addColumn('anchor_end', 'text')
    .addColumn('quote', 'text')
    .addColumn('resolved_at', 'timestamptz')
    .addColumn('resolved_by', 'uuid', col => col.references('users.id').onDelete('set null'))
    .addColumn('edited_at', 'timestamptz')
    .addColumn('deleted_at', 'timestamptz')
    .addColumn('created_at', 'timestamptz', col => col.notNull().defaultTo(sql`now()`))
    .addColumn('updated_at', 'timestamptz', col => col.notNull().defaultTo(sql`now()`))
    .execute()

  await db.schema
    .createIndex('meetings_comments_meeting')
    .on('meetings_comments')
    .columns(['meeting_id', 'created_at'])
    .execute()

  await db.schema
    .createIndex('meetings_comments_thread')
    .on('meetings_comments')
    .column('thread_id')
    .execute()
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('meetings_comments').ifExists().execute()
}
