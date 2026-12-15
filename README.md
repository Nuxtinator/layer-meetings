# @nuxtinator/meetings

One place per meeting for its recordings and files, its pasted transcript,
each participant's own notes, and the tasks that came out of it.

Needs the `records` and `views` layers: a meeting's tasks are `task`
records, so they show up in everyone's task views.

## Model

| Thing | What it is |
|---|---|
| **Meeting** | Title, optional one-line summary, date and time, optional location or link, visibility, and a pasted plain-text transcript |
| **Participant** | A team member, or an outside guest (name and optional email) |
| **File** | Any file uploaded to the private bucket; audio and video get an inline player |
| **Meeting notes** | One shared document per meeting, edited live |
| **Comment** | A thread on the meeting notes, started on selected text or on the notes as a whole, with replies; kept out of the notes |
| **Note** | One per user per meeting, in Markdown, private to its author |
| **Task** | A `task` record (records layer) whose `meeting` field points at the meeting |

Visibility is `org` (everyone with `meetings.read` can see and edit it) or
`private` (only the creator, team members on the meeting, and `meetings.admin`). Only the key is
stored; labels live in [app/utils/meetings-format.ts](app/utils/meetings-format.ts).

## UI

- `/meetings` lists the meetings you can see, each with its summary under the title.
  Search reaches notes, transcripts and your own notes; each result shows how many
  times the term appears and can sort by that. Tags filter the list: show meetings
  with any of the chosen tags, or hide those with a tag.
- `/meetings/:id` is made for running a meeting from the notes: the page fits the window, with a
  one-line header (title, date, location, tags, the Notes, Transcript and Files tabs, and the actions
  menu), the summary on one line below it, and the notes beside Participants (with who can see the
  meeting), Tasks and My notes. The title, date and summary edit in place; clicking the summary opens
  all of it for editing. Each of the three side cards folds to its header; what each person folds is
  kept in their browser for every meeting. On narrower screens the side cards slide in from the
  right from a header button, so they're reachable without scrolling past the notes.
- The meetings sidebar's **My tasks** opens the views layer's built-in "My tasks" view.

**Meeting notes** is one shared document per meeting that everyone who can
edit the meeting writes in together, seeing each other's text and cursors as
they type; everyone else who can see the meeting watches it read-only. It
syncs with Yjs over the WebSocket at `/api/meetings/document-socket`, opened
with a two-minute ticket from `POST /api/meetings/meetings/:id/document/ticket`.
Open documents are held in memory on the server and saved to
`meetings_documents` (Yjs state plus a Markdown copy) shortly after each
change, so the layer assumes a single app server.

The notes keep a **version history** (the history button in the notes header).
Every save also lands in `meetings_document_revisions` as Markdown: edits made
within ten minutes of a version starting fold into it, so steady typing leaves
one version every ten minutes, each listing who edited it. A write through
`meetings_write_notes` and a restore each get their own version, with the
notes as they were kept as the one before. Anyone who can see the meeting can
read the versions; those who can edit it can restore one, which changes the
notes live for everyone. Notes written before version history existed become
the first version the next time someone edits them.

**Headings fold**, like collapsible headings in Google Docs: the arrow
beside a heading hides what sits under it, up to the next heading of the same
or a higher level, and a button in the notes header folds the notes to
their outline (every section with no heading under it folds, so every heading
still shows) or opens them all again. Folding is a way of viewing the notes, not an edit: each
person's folded headings are kept in their own browser (localStorage, per
meeting), so nobody folds a section for anyone else. A heading is known by
its level and text, so a folded heading stays folded when someone else edits
the notes, and through a rename made in the same browser. A cursor that
lands in folded text unfolds it. Agents make a collapsible section by writing
a heading; `<details>` and other HTML stay plain text.

**Comments** sit on the notes without being part of them, so nobody reads
them as agenda and Markdown, AI and MCP reads of the notes never include
them. Selecting text shows a Comment button beside it (or press
Cmd/Ctrl+Alt+M); the + in the comments panel comments on the notes as a
whole. Commented text is highlighted, and clicking it opens its thread. The
comment button in the notes header (with the count of open threads) switches
the side panel to the comments: those on the whole notes first, then threads
in the order their text appears, then any whose text has been removed, then
resolved ones, folded away. Threads have replies, edit and delete of your own
comments, and Resolve (hides the highlight; anyone can reopen). A thread on
selected text stores where that text is as two Yjs relative positions plus
the text as it read (`meetings_comments`), so it follows the text through
everyone's edits; when the text is deleted, or its block is rewritten by
`meetings_write_notes` or a restore, the thread moves to "Text removed" with
its quote kept. Comment changes reach everyone with the notes open over the
notes socket.

**Tasks** lists the meeting's task records (those whose `meeting` field
points at it) through the records API: add, edit, tick done (the task's
first closed status) and delete in place, with a link to each task's record
page. The same tasks are also the parameterized built-in view
`builtin.meeting-tasks.<meetingId>` (registered here), a list and a board
by status under `/views`.

**My notes** are private to each person and save as they type.
Files upload straight from the browser to the bucket through a presigned URL,
up to 4 GB each.

## Access

- Anyone who can see an org-wide meeting can edit it. A private meeting can be
  edited by its creator, team members on it, and `meetings.admin`.
- The creator and `meetings.admin` can delete it and change its visibility.
- Anyone who can see a meeting can keep their own private notes on it.
- Anyone who can see a meeting can see its tasks (a records visibility
  source); editing them follows the records layer's task permissions.
- A task can be assigned to anyone. Assigning someone who can't see it yet
  asks first, as it does everywhere in records.
- Removing a team member from a meeting leaves the tasks assigned to them.
- Deleting a meeting deletes its tasks.
- Anyone who can see a meeting can comment on its notes, reply, resolve and
  reopen. Only a comment's author can edit or delete it.

## Notifications

The records layer tells a task's new assignee, in the app and by email.

People mentioned in the meeting notes, and in a comment, are told in the app
and by email. A reply to a comment thread tells everyone who has commented in
it. Only people who can open the meeting are told; the notice links to the
thread.

## AI

With the `ai` layer loaded and a model chosen for the feature:

| Feature | Does |
|---|---|
| `meetings.summary` | "Summarize transcript" adds a Markdown summary to your notes |
| `meetings.summary_line` | "Write with AI" drafts the meeting's one-line summary from its shared notes and transcript, for you to review before it saves |
| `meetings.todos` | "Suggest from transcript" proposes tasks for you to review before they're created |

Without the `ai` layer, or with no model, the buttons are hidden.

## Permissions

- `meetings.access` — open the app
- `meetings.read` — see and edit org-wide meetings, and private ones you are on
- `meetings.create` — add meetings
- `meetings.admin` — see and edit every meeting

Default grants: `admin` gets all four; `member` gets all but `meetings.admin`.

## Records wiring

Registered in [server/plugins/register-meetings.ts](server/plugins/register-meetings.ts),
implemented in [server/utils/meetings-tasks.ts](server/utils/meetings-tasks.ts):

- a `meetings` ref source (labels, links and the picker for meeting refs);
- a `meeting` ref field added to `task`;
- a visibility source that shows a meeting's tasks to everyone who can see the meeting;
- the parameterized built-in view `meeting-tasks`.

`meetings_009_task_meeting_index` indexes tasks by their meeting.

## MCP

With the `mcp` layer loaded, [mcp/meetings-tools.ts](mcp/meetings-tools.ts)
registers these tools (via [modules/meetings-mcp.ts](modules/meetings-mcp.ts)):

| Tool | Does | Scope |
|---|---|---|
| `meetings_list` | Meetings you can see, newest first, filtered by title | `meetings.read` |
| `meetings_get` | One meeting: details, participants, shared notes as Markdown, open comment threads, tasks; transcript and resolved comments on request | `meetings.read` |
| `meetings_list_people` | Org members, for participants and assignees | `meetings.read` |
| `meetings_create` | A meeting, with summary, team members, guests and transcript | `meetings.create` |
| `meetings_update` | Title, summary, time, location, visibility or transcript | `meetings.read` |
| `meetings_delete` | Deletes a meeting with its notes, tasks and files; creator or meetings admin, and only with `confirm: true` | `meetings.read` |
| `meetings_add_participants` | Team members and guests | `meetings.read` |
| `meetings_write_notes` | Appends Markdown to the shared meeting notes, or replaces them | `meetings.read` |
| `meetings_add_comment` | Starts a comment thread on a quote from the notes (it must match one place) or on the notes as a whole | `meetings.read` |
| `meetings_reply_comment` | Replies to a comment thread | `meetings.read` |
| `meetings_resolve_comment` | Resolves or reopens a comment thread | `meetings.read` |
| `meetings_add_tasks` | Tasks linked to the meeting, with assignee and due date | `meetings.read` |

Changing a meeting follows the same rules as the app: anyone who can see an
org-wide meeting can change it; a private one needs its creator, a team member
on it, or a meetings admin. Admin rights come through the
`meetings.admin` scope, which the layer advertises alongside the tools' scopes;
a token without it acts as a non-admin. `meetings_add_tasks` also needs the
records task create permission. `meetings_write_notes` writes through the open
document, so anyone editing the notes sees the change live; Markdown is
converted with the editor's own schema
([server/utils/meetings-markdown.ts](server/utils/meetings-markdown.ts)).

## Tenancy

With the `tenancy` layer loaded, `meetings_T001_enable_tenancy` adds `org_id` +
row-level security to every table, so each org has its own meetings. The app
registers as `available`, so an org admin turns it on for their org; it
requires the `records` and `views` apps, which stay on while it is.

## Using it in a host

Add to the host's `layers.ts` (after the app layers, before `dev`):

```ts
{ id: 'meetings', pkg: '@nuxtinator/meetings', repo: 'Nuxtinator/layer-meetings', subdir: '', tagPrefix: 'v' }
```

then `bun run setup`. To work on a local checkout, set
`NUXTINATOR_MEETINGS_PATH=/path/to/layer-meetings` in the host's `.env`.
