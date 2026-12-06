# crewboss-chat

A private, threaded web chat for crewboss dots and agent runs. Each dot has its own conversation; agents launched from interactive sessions appear in separate session threads. The service uses Node.js 22.13 or newer and has no package dependencies.

## [Unreleased]

Dot threads now have a **Pause** or **Resume** button in the header. Paused dots are marked in the thread list and header. Messages can still be sent to a paused dot; it reads them after it resumes. Each change adds a system message showing who paused or resumed the dot. This requires crewboss support for `dot pause <name|id> --json`, `dot resume <name|id> --json`, and `active` or `paused` status in `dot list --json`.

## Set up

Install the mod in a crewboss workspace:

```sh
crewboss mod add /path/to/crewboss-chat
```

In the workspace's `crewboss.json`, enable the `web` service in the entry that `mod add` created:

```json
{
  "mods": {
    "chat": {
      "source": "/path/to/crewboss-chat",
      "commit": "<commit from mod add>",
      "services": ["web"]
    }
  }
}
```

Keep the other existing configuration keys. Set `CHAT_ALLOWED_USERS` in the workspace environment or `.env`, then install the service:

```sh
crewboss routines install
tailscale serve --bg 8790
```

The service listens on `127.0.0.1:8790` by default. Tailscale Serve supplies the login headers used for access control. Open the Serve address from an allowed account.

| Setting | Meaning |
| --- | --- |
| `CHAT_ALLOWED_USERS` | Required, comma-separated Tailscale login names allowed into chat. |
| `CHAT_PORT` | Local port; default `8790`. Match the Serve command if changed. |
| `CREWBOSS_DOT` | Dot name or ID shown as **General**. With one dot, it is selected automatically. |
| `CREWBOSS_BIN` | CLI executable; default `crewboss`. |
| `CREWBOSS_CONFIG` | Optional config path passed to every CLI command. |

Environment values take precedence over workspace `.env` values. Messages are appended to `.crewboss/chat/room.jsonl`, with a `thread` field. Older lines without `thread` appear in General. Dot cursors, event cursor, and launched runs are stored in `.crewboss/chat/state.json`. Keep `.crewboss/` out of version control.

This version requires crewboss support for `dot list --json` status fields, `dot add --json`, `dot say --author --json`, `duty messages --after --json`, `duty runs --changed-since --json`, and `events --follow --all-sessions --json` events containing `notify` and `dot`.

## Threads and messages

The phone opens on a thread list. Tap a dot to open its conversation, or use **+** to create a dot. On desktop, the list and selected thread are side by side. The URL hash identifies the selected thread, so browser back returns to the list on a phone. Unread markers are stored per browser and per thread.

The main dot is titled **General**, with its dot name beneath it. If several dots already exist and `CREWBOSS_DOT` is unset, the first listed dot becomes General; that choice is saved so adding dots does not change it. Each other dot has its own thread. Dot home messages, including messages sent through other channels, appear in that dot's thread. Events from agent runs launched by a dot appear there too. Events without a dot or interactive session appear in General. Events from interactive sessions appear in a **Session** thread for the launcher, visible while it has had an event in the last 24 hours. Session threads are read-only except for replies to agent messages or `@persona#id` answers.

Within a dot thread:

- `Hello` goes to that thread's dot.
- `@Scout check this` sends to Scout with your name as author. The current thread shows “Sent to Scout”; the sent message appears in Scout's thread through dot polling.
- `@dev review this change` launches a `dev` agent run in the current thread. Its events stay in that thread.
- `@dev#125 continue` answers run `125`. Replying to an agent message does the same.
- Replying to a dot message sends your answer to the current thread's dot. Dot questions have **Yes** and **No** buttons.

Dot output and agent events are displayed without forwarding their mentions. Dots can talk to each other using `dot say` directly.

Duty rounds appear live in their dot's thread; rounds without a dot appear in General. A running round shows its duty title, elapsed time, persona, and model. Completed cards show the outcome and a short summary; tap to read the full summary and actions. Skipped rounds are stored but hidden in the interface. **Show rounds** in the thread header is on by default and remembered per viewer in this browser. Running rounds contribute to the thread's working count.

## HTTP API

Every route except `/health` requires the allowed Tailscale login header. POST requests require JSON and a matching Origin when Origin is present.

| Route | Result |
| --- | --- |
| `GET /api/threads` | Dot and recent session threads. General first, others by latest activity. Each includes status, last message, thinking, `rounds_running`, and `working_runs` (running agents plus rounds). |
| `GET /api/messages?thread=dot:<id>&after=0&limit=100` | Messages in one thread, ordered by room log ID. `after` and `limit` use the existing cursor rules. |
| `POST /api/messages` | `{ "thread": "dot:<id>", "text": "Hello", "reply_to": 123 }`; `reply_to` is optional and must refer to the same thread. Plain session messages return 400. |
| `GET /api/stream?after=0` | SSE for new messages (each includes `thread`), updated round messages with the same ID, and `threads` events when thread metadata changes. |
| `POST /api/dots` | `{ "name": "Scout" }`; creates a dot and returns its thread. Names are 1–40 letters, digits, spaces, hyphens, or underscores. |
| `POST /api/dots/:id/pause`, `POST /api/dots/:id/resume` | Empty JSON object `{}`; changes the dot state and returns its updated thread. Unknown dot IDs return 404. |
| `GET /api/me`, `GET /api/members` | Current viewer and mention/presence data. |

## Security

The HTTP service binds only to loopback. Every route except `/health` requires a `Tailscale-User-Login` header matching `CHAT_ALLOWED_USERS`; the browser displays `Tailscale-User-Name` when present. Publish it only through a trusted proxy that supplies these headers and prevents clients from forging them. POST requests reject a mismatched Origin and limit bodies to 16 KB and message text to 4000 characters. Message content is rendered as plain text in the browser. Anyone on the allowlist can send commands to dots and runs; choose that list accordingly.

## Development

Run the suite with:

```sh
env -u CREWBOSS_CONFIG -u CREWBOSS_RUN_ID -u CREWBOSS_NOTIFY bash -c 'ulimit -v 4000000; timeout 300 node --test'
```

Tests use fake crewboss calls and in-memory HTTP requests. The preview fixture in the chat preview scratchpad uses three fake dots and one interactive session.
