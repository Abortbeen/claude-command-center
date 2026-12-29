# Command Center for Claude Code

A sidebar that lists every Claude Code session on your machine, grouped by project, with live status. Pick one to switch to it.

- **Live status**: Working, Needs input, Idle, Done, Failed or Inactive, refreshed every 3 seconds.
- **All sessions**: background sessions, sessions open in other terminals, and the 100 most recent saved conversations.
- **Filter**: show only the sessions that need you.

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

## What switching does

| The session you pick | What happens |
| --- | --- |
| Saved, same project | It replaces the current conversation, as `/resume` does. The current one stays saved. |
| Saved, another project, or picked while Claude is working | It opens on top with `claude --resume`. Exit it to come back. |
| Background | It opens on top with `claude attach`. |
| Open in another terminal | Not switched. Two processes on one conversation would mix them up. Run `/bg` in that terminal first, then pick it. |

Inside a background session you opened this way, press `ctrl+z` to go back before picking another.

## Limits

- Claude Code decides where a pane docks. A plugin cannot choose the side.
- Switching works in the terminal only, and opening a session on top is not supported on Windows.

## Privacy

The plugin runs `claude agents --json` and reads titles and folders from the transcripts in your Claude config folder. It sends nothing anywhere.

## Development

```
claude --plugin-dir .
claude plugin validate .
claude plugin test .
```

## License

MIT
