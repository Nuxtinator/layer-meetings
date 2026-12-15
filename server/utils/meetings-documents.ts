// Live shared notes. Each open meeting document is a room held in memory on
// this server: a Yjs doc plus awareness (who is here, where their cursor is).
// Peers speak the y-websocket sync and awareness messages, plus three of our
// own: an auth message carrying a ticket, a Markdown snapshot of the doc, and
// (server to peers) word that the notes' comments changed.
// Rooms persist to meetings_documents shortly after each change and when the
// last peer leaves; each save also updates the notes' version history and
// tells the people it newly mentions.
import * as Y from 'yjs'
import * as syncProtocol from 'y-protocols/sync'
import * as awarenessProtocol from 'y-protocols/awareness'
import * as encoding from 'lib0/encoding'
import * as decoding from 'lib0/decoding'
import type { Peer } from 'crossws'
import { sql } from 'kysely'
import type { JSONContent } from '@tiptap/core'
import { txScopeFor } from '#core/server/utils/after-commit'
import { signScopedToken, verifyScopedToken } from '#core/server/utils/auth'
import type { MeetingsTx } from './meetings-helpers'
import { recordMeetingsRevision, type MeetingsRevisionBaseline } from './meetings-document-revisions'
import { meetingsMentionedUserIds, notifyMeetingsMentions } from './meetings-mentions'
import {
  MEETINGS_DOC_FIELD,
  meetingsFragmentBlocks,
  meetingsFragmentToMarkdown,
  meetingsMarkdownToBlocks,
  replaceMeetingsSection,
  setMeetingsFragmentBlocks,
  type MeetingsSectionEdit
} from './meetings-markdown'

export const MEETINGS_DOC_MESSAGE = { sync: 0, awareness: 1, snapshot: 2, auth: 3, comments: 4 } as const

const TICKET_SCOPE = 'meetings.document'
const AUTH_TIMEOUT_MS = 10_000
const PERSIST_DELAY_MS = 1500

export interface MeetingsDocTicket {
  userId: string
  orgId: string | null
  meetingId: string
  canEdit: boolean
}

// A short-lived credential for one meeting's document, issued by an
// authenticated HTTP request after its access checks.
export function signMeetingsDocTicket(t: MeetingsDocTicket): string {
  return signScopedToken({ ...t, email: null, display_name: '' }, TICKET_SCOPE, '2m')
}

function verifyMeetingsDocTicket(token: string): MeetingsDocTicket | null {
  const claims = verifyScopedToken(token, TICKET_SCOPE) as (Partial<MeetingsDocTicket> & { userId: string }) | null
  if (!claims || typeof claims.meetingId !== 'string') return null
  return { userId: claims.userId, orgId: claims.orgId ?? null, meetingId: claims.meetingId, canEdit: claims.canEdit === true }
}

interface Conn {
  peer: Peer
  userId: string
  canEdit: boolean
  // Awareness client ids this connection controls, removed when it leaves.
  clientIds: Set<number>
}

interface Room {
  key: string
  meetingId: string
  orgId: string | null
  doc: Y.Doc
  awareness: awarenessProtocol.Awareness
  conns: Map<string, Conn>
  loaded: Promise<void>
  markdown: string | null
  updatedBy: string | null
  dirty: boolean
  timer: ReturnType<typeof setTimeout> | null
  // Who changed the notes since the last save.
  editors: Set<string>
  // The next save starts a new version; restoredFrom marks it as a restore.
  startRevision: boolean
  restoredFrom: string | null
  // The notes as saved when the room loaded, for a meeting with no version yet.
  baseline: { ydoc: Uint8Array, at: Date, by: string | null } | null
  // Who the saved notes mention, so a save tells only the people it adds.
  mentioned: Set<string>
  saving: Promise<void>
}

const rooms = new Map<string, Room>()
const pending = new Map<string, { timer: ReturnType<typeof setTimeout> }>()
const connRoom = new Map<string, Room>()

function send(conn: Conn, data: Uint8Array) {
  try {
    conn.peer.send(data)
  } catch {
    // The peer's close hook cleans up.
  }
}

function roomKey(orgId: string | null, meetingId: string): string {
  return `${orgId ?? '-'}:${meetingId}`
}

function roomFor(orgId: string | null, meetingId: string): Room {
  const key = roomKey(orgId, meetingId)
  const existing = rooms.get(key)
  if (existing) return existing

  const doc = new Y.Doc()
  const awareness = new awarenessProtocol.Awareness(doc)
  awareness.setLocalState(null)

  const room: Room = {
    key,
    meetingId,
    orgId,
    doc,
    awareness,
    conns: new Map(),
    loaded: Promise.resolve(),
    markdown: null,
    updatedBy: null,
    dirty: false,
    timer: null,
    editors: new Set(),
    startRevision: false,
    restoredFrom: null,
    baseline: null,
    mentioned: new Set(),
    saving: Promise.resolve()
  }

  room.loaded = txScopeFor(orgId)(async (tx) => {
    const row = await tx
      .selectFrom('meetings_documents')
      .select(['ydoc', 'updated_at', 'updated_by'])
      .where('meeting_id', '=', meetingId)
      .executeTakeFirst()
    if (!row) return
    const ydoc = new Uint8Array(row.ydoc)
    Y.applyUpdate(doc, ydoc, 'load')
    room.baseline = { ydoc, at: new Date(row.updated_at), by: row.updated_by }
    room.mentioned = meetingsMentionedUserIds(meetingsFragmentToMarkdown(doc.getXmlFragment(MEETINGS_DOC_FIELD)))
  })

  doc.on('update', (update: Uint8Array, origin: unknown) => {
    const encoder = encoding.createEncoder()
    encoding.writeVarUint(encoder, MEETINGS_DOC_MESSAGE.sync)
    syncProtocol.writeUpdate(encoder, update)
    const message = encoding.toUint8Array(encoder)
    for (const conn of room.conns.values()) {
      if (conn !== origin) send(conn, message)
    }
    if (origin !== 'load') {
      if (origin && typeof origin === 'object' && 'userId' in origin) {
        room.updatedBy = (origin as Conn).userId
        room.editors.add(room.updatedBy)
      }
      schedulePersist(room)
    }
  })

  awareness.on('update', ({ added, updated, removed }: { added: number[], updated: number[], removed: number[] }, origin: unknown) => {
    const changed = [...added, ...updated, ...removed]
    if (origin && typeof origin === 'object' && 'clientIds' in origin) {
      const conn = origin as Conn
      for (const id of added) conn.clientIds.add(id)
      for (const id of removed) conn.clientIds.delete(id)
    }
    const encoder = encoding.createEncoder()
    encoding.writeVarUint(encoder, MEETINGS_DOC_MESSAGE.awareness)
    encoding.writeVarUint8Array(encoder, awarenessProtocol.encodeAwarenessUpdate(awareness, changed))
    const message = encoding.toUint8Array(encoder)
    for (const conn of room.conns.values()) send(conn, message)
  })

  rooms.set(key, room)
  return room
}

function schedulePersist(room: Room) {
  room.dirty = true
  if (room.timer) return
  room.timer = setTimeout(() => {
    room.timer = null
    persist(room).catch(e => console.error('[meetings] failed to save shared notes', room.meetingId, e))
  }, PERSIST_DELAY_MS)
}

function baselineMarkdown(baseline: NonNullable<Room['baseline']>): MeetingsRevisionBaseline {
  const doc = new Y.Doc()
  try {
    Y.applyUpdate(doc, baseline.ydoc)
    return { markdown: meetingsFragmentToMarkdown(doc.getXmlFragment(MEETINGS_DOC_FIELD)), at: baseline.at, by: baseline.by }
  } finally {
    doc.destroy()
  }
}

// Saves run one at a time per room, so each sees the version the last one wrote.
function persist(room: Room): Promise<void> {
  const run = room.saving.then(() => save(room))
  room.saving = run.catch(() => {})
  return run
}

async function save(room: Room): Promise<void> {
  if (!room.dirty) return
  room.dirty = false
  const ydoc = Y.encodeStateAsUpdate(room.doc)
  const markdown = room.markdown
  const revision = {
    markdown: meetingsFragmentToMarkdown(room.doc.getXmlFragment(MEETINGS_DOC_FIELD)),
    editors: [...room.editors],
    startNew: room.startRevision,
    restoredFrom: room.restoredFrom
  }
  const baseline = room.baseline
  const mentioned = meetingsMentionedUserIds(revision.markdown)
  // A restore brings back old text: the people it mentions were told then.
  const newlyMentioned = revision.restoredFrom ? [] : [...mentioned].filter(id => !room.mentioned.has(id))
  room.editors.clear()
  // A restore stands as its own version: edits after it start the next one.
  room.startRevision = revision.restoredFrom !== null
  room.restoredFrom = null
  try {
    await txScopeFor(room.orgId)(async (tx) => {
      await tx
        .insertInto('meetings_documents')
        .values({ meeting_id: room.meetingId, ydoc, body_md: markdown ?? '', updated_by: room.updatedBy })
        .onConflict(oc => oc.column('meeting_id').doUpdateSet({
          ydoc,
          body_md: markdown ?? sql<string>`meetings_documents.body_md`,
          updated_by: room.updatedBy,
          updated_at: sql`now()`
        }))
        .execute()
      await recordMeetingsRevision(tx, {
        meetingId: room.meetingId,
        ...revision,
        baseline: baseline ? () => baselineMarkdown(baseline) : null
      })
      await notifyMeetingsMentions(tx, room, room.updatedBy, newlyMentioned)
    })
    room.baseline = null
    room.mentioned = mentioned
  } catch (e) {
    room.dirty = true
    for (const id of revision.editors) room.editors.add(id)
    room.startRevision ||= revision.startNew
    room.restoredFrom ??= revision.restoredFrom
    throw e
  }
}

async function closeRoomIfEmpty(room: Room) {
  if (room.conns.size > 0) return
  if (room.timer) {
    clearTimeout(room.timer)
    room.timer = null
  }
  try {
    await persist(room)
  } catch (e) {
    console.error('[meetings] failed to save shared notes', room.meetingId, e)
  }
  if (room.conns.size > 0 || rooms.get(room.key) !== room) return
  rooms.delete(room.key)
  room.awareness.destroy()
  room.doc.destroy()
}

export async function flushMeetingsDocuments(): Promise<void> {
  await Promise.all([...rooms.values()].map(async (room) => {
    if (room.timer) clearTimeout(room.timer)
    room.timer = null
    await persist(room).catch(e => console.error('[meetings] failed to save shared notes', room.meetingId, e))
  }))
}

export function openMeetingsDocPeer(peer: Peer) {
  // A peer that never authenticates is dropped.
  const timer = setTimeout(() => peer.close(4401, 'Unauthorized'), AUTH_TIMEOUT_MS)
  pending.set(peer.id, { timer })
}

async function authenticate(peer: Peer, token: string) {
  const waiting = pending.get(peer.id)
  if (!waiting) return
  clearTimeout(waiting.timer)
  pending.delete(peer.id)

  const ticket = verifyMeetingsDocTicket(token)
  if (!ticket) {
    peer.close(4401, 'Unauthorized')
    return
  }

  const room = roomFor(ticket.orgId, ticket.meetingId)
  const conn: Conn = { peer, userId: ticket.userId, canEdit: ticket.canEdit, clientIds: new Set() }
  room.conns.set(peer.id, conn)
  connRoom.set(peer.id, room)

  try {
    await room.loaded
  } catch (e) {
    console.error('[meetings] failed to load shared notes', room.meetingId, e)
    peer.close(1011, 'Could not load the document')
    return
  }

  const encoder = encoding.createEncoder()
  encoding.writeVarUint(encoder, MEETINGS_DOC_MESSAGE.sync)
  syncProtocol.writeSyncStep1(encoder, room.doc)
  send(conn, encoding.toUint8Array(encoder))

  const states = room.awareness.getStates()
  if (states.size > 0) {
    const aw = encoding.createEncoder()
    encoding.writeVarUint(aw, MEETINGS_DOC_MESSAGE.awareness)
    encoding.writeVarUint8Array(aw, awarenessProtocol.encodeAwarenessUpdate(room.awareness, [...states.keys()]))
    send(conn, encoding.toUint8Array(aw))
  }
}

export async function handleMeetingsDocMessage(peer: Peer, data: Uint8Array) {
  const decoder = decoding.createDecoder(data)
  const type = decoding.readVarUint(decoder)

  if (type === MEETINGS_DOC_MESSAGE.auth) {
    await authenticate(peer, decoding.readVarString(decoder))
    return
  }

  const room = connRoom.get(peer.id)
  const conn = room?.conns.get(peer.id)
  if (!room || !conn) return
  await room.loaded

  if (type === MEETINGS_DOC_MESSAGE.sync) {
    const encoder = encoding.createEncoder()
    encoding.writeVarUint(encoder, MEETINGS_DOC_MESSAGE.sync)
    const syncType = decoding.readVarUint(decoder)
    if (syncType === syncProtocol.messageYjsSyncStep1) {
      syncProtocol.readSyncStep1(decoder, encoder, room.doc)
    } else if (conn.canEdit && syncType === syncProtocol.messageYjsSyncStep2) {
      syncProtocol.readSyncStep2(decoder, room.doc, conn)
    } else if (conn.canEdit && syncType === syncProtocol.messageYjsUpdate) {
      syncProtocol.readUpdate(decoder, room.doc, conn)
    }
    if (encoding.length(encoder) > 1) send(conn, encoding.toUint8Array(encoder))
  } else if (type === MEETINGS_DOC_MESSAGE.awareness) {
    awarenessProtocol.applyAwarenessUpdate(room.awareness, decoding.readVarUint8Array(decoder), conn)
  } else if (type === MEETINGS_DOC_MESSAGE.snapshot && conn.canEdit) {
    room.markdown = decoding.readVarString(decoder).slice(0, 512 * 1024)
    room.updatedBy = conn.userId
    schedulePersist(room)
  }
}

export async function closeMeetingsDocPeer(peer: Peer) {
  const waiting = pending.get(peer.id)
  if (waiting) {
    clearTimeout(waiting.timer)
    pending.delete(peer.id)
  }
  const room = connRoom.get(peer.id)
  connRoom.delete(peer.id)
  const conn = room?.conns.get(peer.id)
  if (!room || !conn) return
  room.conns.delete(peer.id)
  awarenessProtocol.removeAwarenessStates(room.awareness, [...conn.clientIds], null)
  await closeRoomIfEmpty(room)
}

export interface MeetingsDocTarget {
  orgId: string | null
  meetingId: string
}

// Tells everyone with the notes open that its comments changed, so they fetch them again.
export function broadcastMeetingsComments(target: MeetingsDocTarget): void {
  const room = rooms.get(roomKey(target.orgId, target.meetingId))
  if (!room) return
  const encoder = encoding.createEncoder()
  encoding.writeVarUint(encoder, MEETINGS_DOC_MESSAGE.comments)
  const message = encoding.toUint8Array(encoder)
  for (const conn of room.conns.values()) send(conn, message)
}

// Runs `fn` on the shared notes' Yjs doc: the open room's when there is one
// (it may hold edits not saved yet), else a copy of the saved document.
export async function withMeetingsNotesDoc<T>(tx: MeetingsTx, target: MeetingsDocTarget, fn: (doc: Y.Doc) => T): Promise<T> {
  const room = rooms.get(roomKey(target.orgId, target.meetingId))
  let loaded = false
  if (room) {
    try {
      await room.loaded
      loaded = true
    } catch {
      // A room that failed to load falls back to the saved copy.
    }
  }
  if (room && loaded) return fn(room.doc)
  const row = await tx.selectFrom('meetings_documents').select('ydoc').where('meeting_id', '=', target.meetingId).executeTakeFirst()
  const doc = new Y.Doc()
  try {
    if (row) Y.applyUpdate(doc, new Uint8Array(row.ydoc))
    return fn(doc)
  } finally {
    doc.destroy()
  }
}

// The shared notes as Markdown, from the open room when there is one (it may
// hold edits not saved yet), else from the saved document.
export async function readMeetingsDocument(tx: MeetingsTx, target: MeetingsDocTarget): Promise<string> {
  const room = rooms.get(roomKey(target.orgId, target.meetingId))
  if (room) {
    try {
      await room.loaded
      return meetingsFragmentToMarkdown(room.doc.getXmlFragment(MEETINGS_DOC_FIELD))
    } catch {
      // A room that failed to load falls back to the saved copy.
    }
  }
  const row = await tx.selectFrom('meetings_documents').select('ydoc').where('meeting_id', '=', target.meetingId).executeTakeFirst()
  if (!row) return ''
  const doc = new Y.Doc()
  try {
    Y.applyUpdate(doc, new Uint8Array(row.ydoc))
    return meetingsFragmentToMarkdown(doc.getXmlFragment(MEETINGS_DOC_FIELD))
  } finally {
    doc.destroy()
  }
}

// Appends Markdown to the shared notes, replaces them with it, or replaces
// what sits under one heading (`{ section: heading }`, the rest untouched),
// through the room so everyone with the notes open sees the change live.
// Unchanged blocks keep their identity, so edits people are making elsewhere
// in the notes carry on. The write gets its own version, with the notes as
// they were saved as the one before it; `restoredFrom` marks it as restoring
// that version. Saves before returning when nobody has the notes open.
// Returns the notes as Markdown, and for a section edit what it changed.
export async function writeMeetingsDocument(
  target: MeetingsDocTarget,
  userId: string,
  markdown: string,
  mode: 'append' | 'replace' | { section: string },
  options: { restoredFrom?: string } = {}
): Promise<{ notes: string, section: Omit<MeetingsSectionEdit, 'blocks'> | null }> {
  const room = roomFor(target.orgId, target.meetingId)
  let result: string
  let section: Omit<MeetingsSectionEdit, 'blocks'> | null = null
  try {
    await room.loaded
    if (room.timer) {
      clearTimeout(room.timer)
      room.timer = null
    }
    await persist(room)
    const fragment = room.doc.getXmlFragment(MEETINGS_DOC_FIELD)
    const added = meetingsMarkdownToBlocks(markdown)
    let blocks: JSONContent[]
    if (mode === 'replace') {
      blocks = added
    } else if (mode === 'append') {
      blocks = [...meetingsFragmentBlocks(fragment), ...added]
    } else {
      const { blocks: edited, ...change } = replaceMeetingsSection(meetingsFragmentBlocks(fragment), mode.section, added)
      blocks = edited
      section = change
    }
    room.startRevision = true
    room.restoredFrom = options.restoredFrom ?? null
    room.doc.transact(() => setMeetingsFragmentBlocks(fragment, blocks), { userId })
    // A write that changed nothing leaves no version to mark as a restore.
    if (!room.dirty) room.restoredFrom = null
    result = meetingsFragmentToMarkdown(fragment)
    room.markdown = result
    room.updatedBy = userId
    schedulePersist(room)
  } catch (e) {
    await closeRoomIfEmpty(room)
    throw e
  }

  if (room.conns.size === 0) {
    if (room.timer) {
      clearTimeout(room.timer)
      room.timer = null
    }
    try {
      await persist(room)
    } finally {
      await closeRoomIfEmpty(room)
    }
  }
  return { notes: result, section }
}
