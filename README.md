# Command Center for Claude Code

**All your Claude Code sessions in one sidebar. See what is running, what needs you, and switch with a click, without leaving your terminal.**

![Switching between three sessions while a task keeps running](docs/demo.gif)

```
/plugin install command-center --marketplace Abortbeen/claude-command-center
```

## Why

Several sessions soon mean several terminals, and no way to tell which one is waiting for you. Command Center lists them all beside your conversation:

- **Switch in place.** Pick a session and it takes over the same terminal, in about a second. The sidebar stays.
- **Nothing stops.** The task you leave keeps running in the background. Come back whenever you like.
- **See who needs you.** Working, Needs input, Idle, Done, Failed or Inactive, refreshed every 3 seconds. Press `n` to show only the sessions waiting for you.
- **Every session, by project.** Background sessions, sessions open in other terminals, and your 100 most recent saved conversations.
- **Keyboard or mouse.** `alt+a` opens it, `Tab` and `Enter` switch.

| A task at work, and one that needs you | Switched away: the task is still working |
| --- | --- |
| ![The sidebar beside a running task](docs/sidebar.png) | ![Another session on screen while the first one works](docs/switched.png) |

<sub>Recorded from real Claude Code sessions, in a demo folder with sample projects.</sub>

## Install

At the prompt of a Claude Code session in a terminal:

```
/plugin install command-center --marketplace Abortbeen/claude-command-center
```

Answer `y` to add the marketplace, then choose a scope. From a shell:

```
claude plugin install command-center --marketplace Abortbeen/claude-command-center
```

Developed and tested on Claude Code 2.1.358. It relies on hooks modules, so an older version may not load it.

## Use

The sidebar docks beside the conversation in the fullscreen layout (`/tui fullscreen`). It opens by itself in terminals of 144 columns or more. In a narrower one, run `/center`.

| Key | Action |
| --- | --- |
| `alt+a`, or `/center` | Open the sidebar and give it the keyboard; press again to close it |
| `ctrl+x` `tab`, or a click | Give the sidebar the keyboard |
| `Tab` / `shift+tab`, `Enter` | Choose a session, switch to it |
| Arrows | Scroll |
| `a` / `n` | All sessions / only those that need you |
| `m` | Show more |
| `Esc` | Back to the prompt |

To use another shortcut, bind `command:center` in `~/.claude/keybindings.json`. This one is `ctrl+x`, then `a`:

```json
{
  "bindings": [
    { "context": "Chat", "bindings": { "ctrl+x a": "command:center" } }
  ]
}
```

To stop it opening by itself, turn off **Open at start** in `/config`.

## Switching

The session you pick takes the place of the one on screen, in the same terminal. The sidebar stays, so you can pick the next one from there.

- **What you leave keeps running.** Its task goes on in the background, and its status stays live in the list. Pick it again to come back.
- **A saved conversation** is resumed as a background session first, then shown.
- **A session in a folder you have not trusted** shows Claude Code's own trust question first. The home folder asks every time, because Claude Code never trusts it for good.
- **A session open in another terminal** asks before it moves: it is closed there and continues here. A busy one is not moved.
- **The session you started the terminal with** is marked `this terminal`. It stays beneath the others. Quit it to give the terminal back to your shell; the background sessions run on.

Sessions you opened stay in the background until you stop them, in `claude agents` or with `claude stop <id>`.

## Limits

- Claude Code decides where a pane docks. A plugin cannot choose the side.
- Switching works in the terminal only, on Linux and macOS. It has been tested on Linux.
- A session you opened yourself with `claude attach` shows the sidebar but cannot switch from it.

## Privacy

The plugin runs `claude` and `ps` on your machine, and reads titles and folders from the transcripts in your Claude config folder. It sends nothing anywhere.

## Development

```
claude --plugin-dir .
claude plugin validate .
claude plugin test .
```

## License

MIT
