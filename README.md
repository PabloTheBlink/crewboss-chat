# crewboss-chat

A private group chat for people, crewboss dots, and agent runs. One local web service keeps a shared room, forwards mentions, and streams new messages to the browser. The mod uses Node.js 22.13 or newer and has no package dependencies.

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

Keep the other existing configuration keys. Set at least `CHAT_ALLOWED_USERS` in the workspace environment or `.env`, then install the service:

```sh
crewboss routines install
tailscale serve --bg 8790
```

The service listens on `127.0.0.1:8790` by default. Tailscale Serve supplies the login headers used for access control. Open the Serve address from an allowed account.

| Setting | Meaning |
| --- | --- |
| `CHAT_ALLOWED_USERS` | Required, comma-separated Tailscale login names allowed into the room. |
| `CHAT_PORT` | Local port; default `8790`. Match the Serve command if changed. |
| `CREWBOSS_DOT` | Default dot name or ID. Optional when exactly one dot exists. |
| `CREWBOSS_BIN` | CLI executable; default `crewboss`. |
| `CREWBOSS_CONFIG` | Optional config path passed to every CLI command. |

Environment values take precedence over workspace `.env` values. Messages are appended to `.crewboss/chat/room.jsonl`; cursors and launched runs are stored in `.crewboss/chat/state.json`. Keep `.crewboss/` out of version control.

The minimum requirement is a crewboss version with `dot say --author` and `duty messages --after`.

## Talk in the room

- `Hello` goes to the default dot. If several dots exist, set `CREWBOSS_DOT`.
- `@Nova check this` goes to that dot. Mention several dots to send each one the message.
- `@dev review this change` launches a `dev` agent run. Its run ID appears when the started event arrives.
- `@dev#125 continue` answers run `125`. Replying to an agent message does the same.
- Replying to a dot message sends your answer to that dot. Dot questions have **Yes** and **No** buttons.

Dot messages can mention another dot or a specific run. Agent questions, blocked events, and finished events appear in the room; an agent event can mention a dot. The room pauses bot-to-bot forwarding after five forwarded messages. Any human message resumes it.

## Security

The HTTP service binds only to loopback. Every route except `/health` requires a `Tailscale-User-Login` header matching `CHAT_ALLOWED_USERS`; the browser displays `Tailscale-User-Name` when present. Publish it only through a trusted proxy that supplies these headers and prevents clients from forging them. POST requests require JSON, reject a mismatched Origin, and limit bodies to 16 KB and message text to 4000 characters. Message content is rendered as plain text in the browser. Anyone on the allowlist can send commands to dots and runs; choose that list accordingly.

## Development

Run the suite with `node --test`. Tests use fake crewboss calls and in-memory HTTP requests.
