import type { Kysely } from 'kysely'
import { sql } from 'kysely'

// Earlier versions of a meeting's shared notes, as Markdown. `edited_by` lists
// who changed the notes in that version; `restored_from` marks a version made
// by restoring an older one.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('meetings_document_revisions')
    .addColumn('id', 'uuid', col => col.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('meeting_id', 'uuid', col => col.notNull().references('meetings.id').onDelete('cascade'))
    .addColumn('body_md', 'text', col => col.notNull())
    .addColumn('edited_by', sql`uuid[]`, col => col.notNull())
    .addColumn('restored_from', 'uuid', col => col.references('meetings_document_revisions.id').onDelete('set null'))
    .addColumn('created_at', 'timestamptz', col => col.notNull().defaultTo(sql`now()`))
    .addColumn('updated_at', 'timestamptz', col => col.notNull().defaultTo(sql`now()`))
    .execute()

  await db.schema
    .createIndex('meetings_document_revisions_meeting')
    .on('meetings_document_revisions')
    .columns(['meeting_id', 'created_at desc'])
    .execute()
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('meetings_document_revisions').ifExists().execute()
}
