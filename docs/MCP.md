# Connecting agents

This page is for the person who connects an agent, and for scripts. What an agent itself has to know is in [For agents](../README.md#for-agents) and, longer, in [SKILL.md](../skills/napkin-canvas/SKILL.md).

- [Settings](#settings)
- [claude.ai and other clients over HTTP](#claudeai-and-other-clients-over-http)
- [All tools](#all-tools)
- [Several agents on one board](#several-agents-on-one-board)
- [HTTP API](#http-api)

## Settings

Start a server first: the app (`napkin open DIR`), or `napkin serve DIR` without a window. Then add one local (stdio) MCP server to your agent. The command is the same for every agent:

```bash
napkin mcp
```

**The short way.** On the app's home screen, **Copy for any agent** copies a message with this command. Paste it into the agent's chat, and the agent adds the server to its own settings. Or say it yourself: "add a local MCP server named napkin with the command `napkin mcp`".

**Claude Code**

```bash
claude mcp add napkin -- napkin mcp --agent Claude
```

or in the project's `.mcp.json`:

```json
{
  "mcpServers": {
    "napkin": {
      "command": "napkin",
      "args": ["mcp", "--agent", "Claude"],
      "env": { "NAPKIN_URL": "http://127.0.0.1:4318" }
    }
  }
}
```

**Codex**

```bash
codex mcp add napkin -- napkin mcp --agent Codex
```

or in `~/.codex/config.toml`:

```toml
[mcp_servers.napkin]
command = "napkin"
args = ["mcp", "--agent", "Codex"]
env = { NAPKIN_URL = "http://127.0.0.1:4318" }
```

**OpenCode**, in `opencode.json`:

```json
{
  "mcp": {
    "napkin": { "type": "local", "command": ["napkin", "mcp"] }
  }
}
```

**Cursor, T3 Code and any other client for stdio servers**

```json
{
  "command": "napkin",
  "args": ["mcp", "--agent", "Cursor"],
  "env": { "NAPKIN_URL": "http://127.0.0.1:4318", "NAPKIN_PROJECT": "default" }
}
```

Good to know:

- If the client does not find `napkin` on its `PATH`, write the full path to the program: `/Applications/Napkin Canvas.app/Contents/MacOS/napkin`, or what `which napkin` prints.
- Without `--agent` the name on the board comes from the client (`claude-code` becomes `Claude`, `opencode` becomes `Opencode`). Give a name when two sessions of the same agent share a board. A name has 1 to 24 characters from `A–Z a–z 0–9 _ . -` and starts with a letter or digit.
- With several boards open as [tabs](BOARD.md#tabs), an agent stays on the one that was in front at its first call. `board_use` takes it to another. To start on a certain board, use the address from the menu of its tab as `NAPKIN_URL`: `http://127.0.0.1:4318/?board=ID`.
- `NAPKIN_PROJECT` sets the project of the board that is used when a call names none.
- `mention_wait` and `events_wait` send a sign of life while they wait, so clients that stop a tool after 60 seconds of silence stay connected.
- For a server on another machine, see [deploy/README.md](../deploy/README.md#4-connecting-remote-coding-agents-mcp--cli).

## claude.ai and other clients over HTTP

A client that cannot start a program on your computer connects to the server itself, at `/mcp`. It speaks MCP's Streamable HTTP in the versions from 2025-03-26 to 2025-11-25. claude.ai reaches it only at a public `https` address with a token: [deploy/README.md](../deploy/README.md) says how to run such a server.

On claude.ai, add a custom connector with the address `https://canvas.example.com/mcp` and keep **OAuth** as the way to sign in. When you connect, a page of your own server asks for its token. In an organization everyone sees the connector, but only who knows the token can connect it.

In Claude Code, `claude mcp add --transport http napkin https://canvas.example.com/mcp` leads to the same page. A client that sends a fixed header can use `Authorization: Bearer YOUR_TOKEN` instead. Do not enter the token as a header or API key in a connector you share: everyone who has the connector would then use it.

- Signing in never gives the token to the client. It gets keys of its own that open `/mcp` and nothing else: one for an hour, and one that renews it and ends after 90 days without use. To sign everyone out, change `NAPKIN_TOKEN` and restart the server.
- A sign-in can only lead back to claude.ai, claude.com or a program on your own computer (`localhost`). Other clients on the web need the header.
- The other tools are the same as with `napkin mcp`. The board's files are on the server, so the agent reads and writes them with `file_read`, `file_write`, `artboard_create` and `artboard_patch`.
- The server remembers nothing between two calls, so there is no `boards_list` and no `board_use`. With several boards open as tabs in the app, `/mcp?board=ID` names one; without it a call goes to the board in front. `/mcp?project=NAME` sets the board that is used when a call names none, and `/mcp?agent=NAME` the name on the board. Without one the name comes from the client.
- A call that takes longer than 10 seconds answers as an event stream with a sign of life every 10 seconds, so a proxy such as Cloudflare does not end it.
- `GET` and `DELETE` answer 405: the server starts no messages of its own and has no session to end.

## All tools

| Group | Tools |
|---|---|
| Open boards | `boards_list`, `board_use` |
| Board | `board_get`, `card_add`, `card_update`, `card_delete`, `connect`, `disconnect`, `board_restore`, `show`, `draw` |
| Artboards | `artboard_list`, `artboard_open`, `artboard_create`, `artboard_duplicate`, `artboard_inspect`, `artboard_tree`, `artboard_patch`, `artboard_shot`, `export_pdf` |
| Fonts | `fonts_list`, `font_install` |
| Projects and files | `projects_list`, `project_create`, `file_read`, `file_write` |
| Working together | `selection_get`, `agents_list`, `agent_join`, `agent_cursor`, `agent_claim`, `agent_release`, `agent_broadcast`, `mentions`, `mention_reply`, `mention_done`, `mention_wait`, `events_wait` |

`napkin api OP --fields` prints what a tool takes, for example `napkin api artboard_shot --fields`. It needs no server.

## Several agents on one board

Agents do the real work in files, with their own tools. They use the board to see the result, to tell each other what they do, and to be told what to change.

**Files.** The server watches the folder. When a file changes, it waits until nothing has been written for 35 ms, then draws the artboards that use it. Every connected agent gets an `artboard_reloaded` event. What the app itself writes is not reported as a change from outside.

**Screenshots.** `artboard_shot` and `napkin shot` draw a slide without starting a browser: about 10 ms for a slide of 1920×1080 that is already loaded, PNG included. One element, or `scale: 0.5`, takes less. `selection_get` with `shot: true` returns a picture of what the person has selected.

**Telling each other.**

| Tool | What it is for |
|---|---|
| `agent_join` | Say who you are, with a note. Your cursor with your name and colour appears on the board. |
| `agents_list` | Who is here, what they work on, and what is claimed. |
| `selection_get` | What the person has selected: cards, the open artboard, the element with `file:line`. "This", "here" and "that heading" usually mean the selection. |
| `agent_claim`, `agent_release` | Reserve a card, artboard or area. A claim ends after 300 s unless you set another time or claim again. The person sees a lock with your name. If someone else holds it, the call fails and names the holder. |
| `agent_cursor` | Show where you work and what you do (`inspecting`, `editing`, `rendering` and so on). |
| `agent_broadcast` | One line to all agents and to the person: "1A hero done, taking 1B". |
| `events_wait` | Wait for what happens on the board (`artboard_reloaded`, `selection`, `presence`, `broadcast`, `board`). Pass `next` of the last answer as `since`. |
| `mentions`, `mention_wait` | Notes that say `@agent` or `@YourName`. `@agent` is any agent, and the first to take the note keeps it, never two. `mention_wait` returns as soon as you are tagged. A tag with no text beside it is not handed out, because the person is still typing. What the person [marks on a slide](BOARD.md#notes-on-slides-in-the-browser) in the browser comes this way too: `pin` has the element, its file and line, `pin.mark` the part they framed, and `code` what they call the note (`1A-2`). |
| `mention_reply`, `mention_done` | Answer a note, or mark it as done when the change itself is the answer. If the person then changes its text, it is open again. |

**An example**

```text
Person   opens the deck: napkin open ./deck
Claude   agent_join {note: "restyling the cover"}           -> a cursor "Claude" appears
Codex    agent_join {note: "copy pass on 02-04"}            -> a cursor "Codex" appears
Claude   agent_claim {targetId: "1A"}                       -> a lock "Claude" on the cover
Codex    agent_claim {targetId: "1A"}                       -> 409: held by Claude, takes 1B
Claude   edits 01-cover.html with its own file tools        -> the cover is drawn again
Claude   artboard_shot {cardId: "1A"}                       -> looks at the PNG, fixes the spacing
Claude   agent_broadcast {text: "1A done"}, agent_release   -> the lock goes away
Person   selects the cover title, presses M, types "@agent make this two lines"
Codex    mention_wait                                       -> gets the note, with h1.hero-title and 01-cover.html:116
Codex    artboard_patch {cardId: "1A", selector: ".hero-title", text: "…"}  -> one line of the file changes
Codex    mention_done {cardId: "…"}
```

Rules for agents, which the server also sends to every MCP client: use one name of your own and pass it on every call, claim before you edit and release when done, never edit a file that another agent has claimed, and inspect again when `artboard_patch` says that the revision has changed.

## HTTP API

Every tool is also a plain HTTP call to the local server. `napkin api` makes such calls from a shell. The operation has the name of the tool with a dot: `board_get` is `board.get`.

```bash
napkin api board.get
napkin api artboard.inspect '{"cardId": "1A", "selector": ".hero-title"}' --agent Claude
napkin api agent.claim '{"targetId": "1B", "note": "copy pass"}' --agent Codex
napkin api events.wait '{"seconds": 30}'
echo '{"text": "1A done"}' | napkin api agent.broadcast - --agent Claude
napkin api agent.cursor --fields        # what the operation takes

# Without the program:
curl -s -X POST 'http://127.0.0.1:4318/api/board.get?project=default' \
     -H 'Content-Type: application/json' -H 'X-Canvas-Agent: Claude' -d '{}'
```

- `POST /api/{op}?project=NAME` takes a JSON body. The header `X-Canvas-Agent` names the agent.
- The header `X-Canvas-Board`, or `?board=`, names one of the open boards by its id, name or folder. `boards.list` lists them. A call without it goes to the board in front, so a script that has to stay on one board should send it. Every answer says in the same header which board it is from. `napkin api` has `--board` for it.
- A board that is not open is a 410 that says what to do.
- An error is `{"error": "..."}` with a status that fits: 400, 403, 404, 410, or 409 for a claim that someone else holds or a revision that has changed. A 409 has details such as `holder`.
- A file or folder that the server cannot read or write is a 500 that names it: `{"error": "...", "path": "..."}`. When the system refused access, for example because macOS took a permission away, the answer also has `"code": "permission_denied"` and a `hint` on how to give it back.
- `card.delete` with a `kind` and no `id` or `ids` would delete every card of that kind. It does so only with `"all": true`.
- `GET /api/events?project=NAME` is a stream of what happens on the board (Server-Sent Events).
- `GET /health` says whether the server is alive.
- `GET /media/{project}/{file}` returns pictures of the board, and `GET /export/{project}/{file}.pdf` a [PDF](CLI.md#pdf-export).

The server listens on `127.0.0.1` and refuses requests from other web pages. With another `--host`, such as `0.0.0.0`, others on the network can reach your files, so the server refuses to start without a token. [deploy/README.md](../deploy/README.md) explains how to run it safely on a network.
