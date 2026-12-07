# Changelog

## 0.7.1

- Show a lead's latest successful round summary and a quiet timestamp for a failed latest attempt.
- Reconcile working presence with crewboss running runs, expire work older than three hours, and cap the typing line at three names.

## 0.7.0

- Show conversation messages by default and put round, agent, and system activity behind a per-thread toggle.
- Count only conversation messages as unread and add a room-wide mark-all-read action.

## 0.6.0

- Require crewboss 0.4 and replace dot/duty calls with team messages and task rounds.
- Show team goals, metric trend, member work today, pending questions, and role proposals in each team thread.
- Add approve and reject actions for pending role proposals and allow setting a goal when creating a team.
- Rename the mod HTTP routes and configuration to team concepts.

## 0.5.0

- Requires a crewboss with `dot pause|resume` and `paused_at` in `dot list --json`.
- Add pause and resume controls to dot threads, with status indicators and a note that paused dots read messages after resuming.
- Expose pause and resume HTTP endpoints and record each change as an attributed system message.

## 0.4.0

- Show live duty rounds as compact, expandable cards in dot threads and General, with a per-viewer Show rounds toggle.
- Update running rounds in place when they finish, and include them in thread working counts and presence.
- Persist round updates in the room log while keeping one message per round on replay.

## 0.3.1

- Handle empty dot histories without passing an invalid zero cursor, and continue polling other dots after a dot error.

## 0.3.0

- Add isolated dot threads with General as the main dot, plus recent read-only interactive session threads.
- Route messages and agent runs within their thread; add dot creation and per-thread unread markers.
- Expose thread metadata, filtered messages, and thread updates over the HTTP API and SSE.
- Keep older room log entries in General and remove bot mention forwarding.

## 0.2.1

- iOS: the page no longer jumps up when the keyboard opens; the composer stays right above it.

## 0.2.0

- Mobile-first chat UI: bubbles (your messages on the right), grouped authors, long agent answers folded with "Show more", a reply button per message, compact header, typing indicator, new-messages pill.
- Composer: 16px auto-growing input, round send button, Enter sends only with a fine pointer; layout follows the on-screen keyboard and safe areas.
- Installable on the home screen (web app manifest and icon).

## 0.1.0

- Add a private web room with dot polling, agent event streaming, mention routing, presence, and a responsive browser UI.
- Add focused routing, bridge, settings, and HTTP tests using fake crewboss calls.
