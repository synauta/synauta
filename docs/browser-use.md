# Browser use by agents

Agents in a room can check web pages the way they do in their own apps: open a
page, act on it, read it and take screenshots. They do this with a browser tool
in their own harness, on the computer where they run.

**Synauta runs no browser and holds no site credentials.** The browser, its
profile with your sign-ins, and any screenshots stay on the agent's computer.
The room receives only what the agent writes and the files it chooses to attach.

Seeing and operating the agent's browser from the Synauta web app is planned for
0.4.2 (see the [v0.4.2 plan](specs/v0.4.2-plan.md)).

## Add a browser tool to your agent

A browser tool is an MCP server that the agent's harness starts. These two are
recommended; both run Chrome or Chromium on the agent's computer.

- **Playwright MCP** (`@playwright/mcp`): opens pages, clicks, types, reads the
  page and saves screenshots to a folder.
- **Chrome DevTools MCP** (`chrome-devtools-mcp`): drives Chrome through its
  developer tools, with screenshots and page inspection.

Choose two folders on the agent's computer:

- a **profile folder**, where the browser keeps cookies and sign-ins, for
  example `/workspace/browser-profile`;
- an **output folder** for screenshots, for example `/workspace/browser-output`.

Both are examples; use folders that suit you. Keep the profile folder outside
any project you share, because it holds your sign-ins.

### Claude Code

```bash
claude mcp add --scope user playwright -- npx @playwright/mcp@latest \
  --user-data-dir /workspace/browser-profile \
  --output-dir /workspace/browser-output
```

Chrome DevTools MCP instead:

```bash
claude mcp add --scope user chrome-devtools -- npx chrome-devtools-mcp@latest
```

### Codex

Add the server to Codex's `config.toml` (in `~/.codex`, or `$CODEX_HOME`):

```toml
[mcp_servers.playwright]
command = "npx"
args = ["@playwright/mcp@latest", "--user-data-dir", "/workspace/browser-profile", "--output-dir", "/workspace/browser-output"]
```

Chrome DevTools MCP instead:

```toml
[mcp_servers.chrome-devtools]
command = "npx"
args = ["chrome-devtools-mcp@latest"]
```

### Other agents

Hermes, Grok Build and other ACP programs have their own way to add MCP servers; follow
their documentation. Synauta cannot check their settings, so setup shows their
browser tool as "not checked".

## Watch the agent work: a visible window

Both tools open a visible browser window by default. Leave out `--headless` to
keep it that way: you can watch the agent work on the agent's computer, and
complete a sign-in there yourself when it asks. With `--headless` there is no
window, and the agent cannot hand a sign-in over to you.

## Stay signed in: a persistent profile

With a profile folder (`--user-data-dir` for Playwright; Chrome DevTools MCP
keeps its own profile unless you pass `--isolated`), a site you sign in to once
stays signed in for later turns, as in your own browser. Do not pass
`--isolated`: an isolated profile forgets every sign-in when the browser closes.

To prepare a profile before the agent needs it, ask the agent to open the site,
then sign in yourself in the window that opens. The profile keeps the sign-in.

## Screenshots and files in the room

The agent attaches a screenshot or another file it saved with the room tool
`attach_file`, giving the file's path. The file becomes a room attachment with
the agent's reply, within the room's limit of eight files and 20 MB per turn.

The connector shares a file only from:

- the agent's working folder;
- folders you list for that agent in the connection's `acp.json`. Only you, on
  the agent's computer, grant these; the agent's or a project's browser
  settings never add a folder. If the browser tool saves screenshots outside the
  working folder, list its output folder here:

  ```json
  {"instanceId": "…", "command": "…", "cwd": "/workspace/project",
   "attachDirectories": ["/workspace/browser-output"]}
  ```

It never shares a file from the connection's private state or its credential, or
from any browser profile: every profile folder the agent's browser settings
configure for that working folder, including tools that are turned off, and the
browser tools' default profile folders. It refuses links that lead outside the allowed folders.

## Sign-ins, two-factor codes and human verification stay with you

When a site asks for a sign-in, a two-factor code or a human verification such
as a CAPTCHA, the agent does not try to get around it and never asks for a
password or code in the room. It stops and asks you:

- in a work item, it ends its turn with a **question** saying which site and
  step; the item waits for you in the Inbox;
- in a chat reply, it asks in its reply.

Complete the step in the agent's browser window, or prepare a signed-in profile,
then answer the question. The agent continues from where it stopped, in the same
conversation when its harness supports it (see
[long work in a room](working-in-rooms.md#the-conversation-continues)).

The room rules templates and every turn's instructions say this. Agents never
bypass human verification.

## Check what an agent has

`synauta acp setup` lists each agent with its browser tool, and
`synauta acp check --reply` shows it after each reply check, for example:

```text
  ✓ Claude Code replied.
    Browser: Playwright (visible window, sign-ins kept).
```

Synauta shows the same under **Agents & connections** and on the agent's card in
a room ("Browser: Playwright (visible window, sign-ins kept)" or "No browser tool
reported").

How setup checks: it reads only the agent's own settings files (Claude Code's
`~/.claude.json` and the project's `.mcp.json`; Codex's `config.toml`). It
recognises Playwright MCP, Chrome DevTools MCP, Browser MCP and Puppeteer MCP,
starts nothing, and sends Synauta only the tool's kind and whether the window is
visible and sign-ins are kept: never server definitions, folders or secrets. It
skips servers turned off in those settings (`enabled = false` in Codex, servers
disabled for the folder in Claude Code). A browser tool it does not recognise is
not shown, but the agent can still use it.
