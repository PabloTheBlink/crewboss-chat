# crewboss-chat

A private, threaded web chat for crewboss teams and agent runs. Each team has its own conversation; agents launched from interactive sessions appear in separate session threads. The service uses Node.js 22.13 or newer and has no package dependencies.

## crewboss 0.4

Each team has one conversation thread. Its compact header shows the goal, the latest and previous metric values, each member’s completed work today, pending questions, and pending role proposals. Approve or reject a proposal in place. The thread header also has **Pause** and **Resume** controls. Messages sent while paused are retained for the team to read after resuming.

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
crewboss install
tailscale serve --bg 8790
```

The service listens on `127.0.0.1:8790` by default. Tailscale Serve supplies the login headers used for access control. Open the Serve address from an allowed account.

| Setting | Meaning |
| --- | --- |
| `CHAT_ALLOWED_USERS` | Required, comma-separated Tailscale login names allowed into chat. |
| `CHAT_PORT` | Local port; default `8790`. Match the Serve command if changed. |
| `CREWBOSS_TEAM` | Team name or ID shown as **General**. With one team, it is selected automatically. |
| `CREWBOSS_BIN` | CLI executable; default `crewboss`. |
| `CREWBOSS_CONFIG` | Optional config path passed to every CLI command. |

Environment values take precedence over workspace `.env` values. Messages are appended to `.crewboss/chat/room.jsonl`, with a `thread` field. Older lines without `thread` appear in General. Team cursors, event cursor, and launched runs are stored in `.crewboss/chat/state.json`. Keep `.crewboss/` out of version control.

This version requires crewboss 0.4. It uses `team list|show|add|say|messages|pause|resume --json`, `task runs --changed-since --json`, `proposal approve|reject --json`, and `events --follow --all-sessions --json`. Run events use `team` and round records use `ended_at`.

## Threads and messages

The phone opens on a thread list. Tap a team to open its conversation, or use **+** to create a team. On desktop, the list and selected thread are side by side. The URL hash identifies the selected thread, so browser back returns to the list on a phone. Unread markers are stored per browser and per thread.

The main team is titled **General**, with its team name beneath it. If several teams already exist and `CREWBOSS_TEAM` is unset, the first listed team becomes General; that choice is saved so adding teams does not change it. Each other team has its own thread. Team messages, including messages sent through other channels, appear in that team's thread. Events from agent runs launched by a team appear there too. Events without a team or interactive session appear in General. Events from interactive sessions appear in a **Session** thread for the launcher, visible while it has had an event in the last 24 hours. Session threads are read-only except for replies to agent messages or `@persona#id` answers.

Within a team thread:

- `Hello` goes to that thread's team.
- `@Scout check this` sends to Scout with your name as author. The current thread shows “Sent to Scout”; the sent message appears in Scout's thread through team polling.
- `@dev review this change` launches a `dev` agent run in the current thread. Its events stay in that thread.
- `@dev#125 continue` answers run `125`. Replying to an agent message does the same.
- Replying to a team message sends your answer to the current thread's team. Team questions have **Yes** and **No** buttons.

Team output and agent events are displayed without forwarding their mentions. Teams can talk to each other using `team say` directly.

Task, team, and member rounds appear live in their team's thread; rounds without a team appear in General. A running round shows its team, member, or task title, elapsed time, persona, and model. Completed cards show the outcome and a short summary; tap to read the full summary and actions. Skipped rounds are stored but hidden in the interface. **Show rounds** in the thread header is on by default and remembered per viewer in this browser. Running rounds contribute to the thread's working count.

## HTTP API

Every route except `/health` requires the allowed Tailscale login header. POST requests require JSON and a matching Origin when Origin is present.

| Route | Result |
| --- | --- |
| `GET /api/threads` | Team and recent session threads. General first, others by latest activity. Each team includes a `header` with goal, metric, members’ work today, questions, and proposals, plus status, last message, thinking, `rounds_running`, and `working_runs` (running agents plus rounds). |
| `GET /api/messages?thread=team:<id>&after=0&limit=100` | Messages in one thread, ordered by room log ID. `after` and `limit` use the existing cursor rules. |
| `POST /api/messages` | `{ "thread": "team:<id>", "text": "Hello", "reply_to": 123 }`; `reply_to` is optional and must refer to the same thread. Plain session messages return 400. |
| `GET /api/stream?after=0` | SSE for new messages (each includes `thread`), updated round messages with the same ID, and `threads` events when thread metadata changes. |
| `POST /api/teams` | `{ "name": "Scout", "goal": "Improve quality" }`; creates a team and returns its thread. Names are 1–40 letters, digits, spaces, hyphens, or underscores. |
| `POST /api/teams/:id/pause`, `POST /api/teams/:id/resume` | Empty JSON object `{}`; changes the team state and returns its updated thread. Unknown team IDs return 404. |
| `POST /api/teams/:id/proposals/:proposalId/approve`, `POST /api/teams/:id/proposals/:proposalId/reject` | Empty JSON object `{}`; decides a pending role proposal belonging to the team and returns the refreshed thread. |
| `GET /api/me`, `GET /api/members` | Current viewer and mention/presence data. |

## Security

The HTTP service binds only to loopback. Every route except `/health` requires a `Tailscale-User-Login` header matching `CHAT_ALLOWED_USERS`; the browser displays `Tailscale-User-Name` when present. Publish it only through a trusted proxy that supplies these headers and prevents clients from forging them. POST requests reject a mismatched Origin and limit bodies to 16 KB and message text to 4000 characters. Message content is rendered as plain text in the browser. Anyone on the allowlist can send commands to teams and runs; choose that list accordingly.

## Development

Run the suite with:

```sh
env -u CREWBOSS_CONFIG -u CREWBOSS_RUN_ID -u CREWBOSS_NOTIFY bash -c 'ulimit -v 2000000; timeout 300 npm test'
```

Tests use fake crewboss calls and in-memory HTTP requests. All crewboss responses are mocked; tests never touch a real crewboss store.
