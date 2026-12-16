# claude-images

[![CI](https://github.com/alessioarcara/claude-images/actions/workflows/ci.yml/badge.svg)](https://github.com/alessioarcara/claude-images/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/alessioarcara/claude-images)](https://github.com/alessioarcara/claude-images/releases)
[![Claude Code](https://img.shields.io/badge/Claude%20Code-2.1.333%2B-d97757)](https://code.claude.com/docs/en/plugins/mods/overview)
[![License: MIT](https://img.shields.io/github/license/alessioarcara/claude-images)](LICENSE)

A Claude Code mod that draws images in the terminal transcript, under the row they belong to, instead of leaving you with `[Image #1]`.

![The same test card read in Claude Code: real pixels on the left, block symbols on the right](docs/media/hero.png)

<sub>Real captures from Rex: the left with `CLAUDE_CODE_FORCE_TERMINAL_IMAGES=1`, the right without it, which is what Warp, iTerm2 and Terminal.app get. See [docs/media](docs/media/README.md).</sub>

- **Every image in the conversation:** the ones you paste or drag in, the ones tools return (a `Read` of a picture, browser screenshots, MCP images) and the files Claude sends you with `SendUserFile`. They come back when you `--resume` or `--continue`.
- **Real pixels** in kitty, Ghostty and Rex, including inside tmux and over ssh.
- **Block symbols everywhere else:** each cell picks the closest of 24 block glyphs and two colours, so shapes and colour survive in any truecolor terminal.
- **Claude knows you see them.** A line in the system prompt says the images are drawn for you, so Claude refers to them by number instead of saying it can't show one.
- **Claude can show you a file.** The `show_image` tool draws an image file, or the first page of a PDF, under its call without Claude reading it, so the picture costs no context.
- **A lightbox:** `/image N`, or a click on a caption, opens a picture big. Step through the conversation's pictures, zoom toward the pointer with the wheel or trackpad, drag to pan.

Without it, Claude Code shows only this:

```
❯ Read test-card.png and tell me in one sentence what it shows.

  Read 1 file (ctrl+o to expand)

⏺ It's a test card for checking inline image rendering: a black-and-white radial sunburst …
```

## Install

At the prompt of a Claude Code terminal session:

```
/plugin install images --marketplace alessioarcara/claude-images
```

Answer `y` to add the marketplace, then pick a scope (user is the usual one).

<details>
<summary>From a shell, or in the desktop app</summary>

```bash
claude plugin install images --marketplace alessioarcara/claude-images
```

In the desktop app, where `/plugin` does not run: click + next to the prompt box, then Plugins, Add marketplace with `alessioarcara/claude-images`, then Add plugin.

</details>

Update with `claude plugin update images@claude-images`, then restart Claude Code.

### Needs

- **Claude Code 2.1.333 or later.** Older versions lack the key and file hooks the mod uses. CI tests 2.1.333 and the latest release.
- **ImageMagick 7 (`magick`)** to decode. On macOS the built-in `sips` stands in when it's missing. For a PDF, ImageMagick needs Ghostscript; on macOS `sips` draws the page when ImageMagick can't. On Ubuntu, the `imagemagick` package is version 6, which has no `magick`: use the official AppImage from the ImageMagick releases, extracted with `--appimage-extract` so it needs no FUSE.

## The lightbox

`/image 3` opens image 3, `/image` the latest, `/image plots/loss.png` an image file, `/image paper/figure.pdf` the first page of a PDF, and `/image list` lists them. A click on a picture's caption opens it too. A path is read as a shell would read it: it may start with `~`, sit in quotes, or have a backslash before each space.

The lightbox holds the keyboard while it is open. `ctrl+x` then `tab` hands the keyboard to the prompt and back, with the lightbox left open.

| | Keys (no click needed) | Mouse and trackpad |
|---|---|---|
| Previous, next | `h` `l` or `←` `→` at fit, or `p` `n` | `❮` `❯`, a thumbnail or its number |
| Zoom | `+` `−`, or `z` `x` | the wheel or a two-finger scroll, toward the pointer |
| Pan | `h` `j` `k` `l` or the arrows once zoomed in, or `w` `a` `s` `d` | drag the picture |
| Fit | `0` or `f` | |
| System viewer | `v` | |
| Close | Esc or `q` | |
| Back to the prompt, and back | `ctrl+x` `tab` | a click on either |

While you're zoomed in, a navigator in the top right corner shows the whole picture with the part in view boxed in orange. Past the picture's own resolution, pixels stay sharp squares rather than blurring.

- **Clicks and drags need Claude Code's fullscreen layout** (`/tui fullscreen`), where the lightbox docks beside the transcript. In the default layout it sits above the prompt and the keys and wheel drive it.
- **Block symbols take no drags or clicks on the picture.** Anything laid over a `Raster` blanks it, so there the wheel, the keys and the buttons drive.
- A mod can't cover the whole screen. For that, press `v`.
- Zoom needs ImageMagick (`magick`); with only `sips` the lightbox shows the picture at fit.

## Where it draws pixels

| Terminal | Draws | Needs |
|---|---|---|
| Ghostty, kitty 0.28+ | Real pixels | Nothing |
| Rex | Real pixels | `CLAUDE_CODE_FORCE_TERMINAL_IMAGES=1` |
| tmux, ssh, from one of the above | Real pixels | `CLAUDE_CODE_FORCE_TERMINAL_IMAGES=1` on the far side, and `set -g allow-passthrough on` in tmux || Warp, iTerm2, Terminal.app, VS Code | Block symbols | Nothing |

Claude Code draws real pixels only in terminals whose XTVERSION name is kitty or Ghostty. Rex supports everything the `Image` element needs (kitty images and Unicode placeholders), but it names itself `rex`. Over ssh or inside tmux, Claude Code can't ask the terminal outside what it draws. In both cases the override tells it.

Set the override only where the terminal can draw the images, never in the `env` block of `~/.claude/settings.json`. There it applies in every terminal, and in one that can't draw them, images break instead of falling back to block symbols. A shell alias can set it per terminal, for example only in Rex:

```bash
alias clauded='CLAUDE_CODE_FORCE_TERMINAL_IMAGES=$([[ $TERM_PROGRAM == rex ]] && echo 1) claude'
```

On a server you reach from such a terminal, set it in that server's alias unconditionally.

Warp draws kitty images sent inline, but not the Unicode placeholders `Image` relies on ([warpdotdev/warp#16312](https://github.com/warpdotdev/warp/pull/16312) adds them). It stays on block symbols. Last checked on Warp v0.2026.11.11.

## Settings

`/plugin configure images@claude-images`, or from a shell `claude plugin configure images@claude-images`:

| Setting | Default | |
|---|---|---|
| `renderer` | `auto` | `auto` picks pixels or symbols as above. `symbols`, `blocks` (plain half blocks) or `pixels` force one. |
| `maxColumns` | 64 | The widest a picture is drawn, in columns. |
| `maxRows` | 22 | The tallest, in rows. Raise both for more detail in block symbols. |

## What it runs

The mod reads the conversation's images, decodes them and draws them. It makes no network or model calls. In a terminal session it adds one section to the system prompt (that you see the images, and how they are numbered) and offers Claude one tool, `show_image`, which takes the path of an image file. It runs these programs:

- `magick` to decode a picture to a PNG and a 480-pixel RGBA copy, or on macOS without ImageMagick, `/usr/bin/sips` and `/usr/bin/base64`
- for a PDF, the same `magick` on its first page alone (`file.pdf[0]`, which ImageMagick draws through Ghostscript), or `/usr/bin/sips`, which draws the page to a JPEG first
- `sh -c 'base64 -d >"$1"'` to write a pasted image to a file first, since ImageMagick 7.1.2 and later refuse a data URI on stdin
- `mkdir -p -m 700`, `chmod 700` and `find <cache> -type f -mtime +7 -delete` for its cache in `$TMPDIR/claude-images`, which only you can read
- `magick -version`, once, to know whether ImageMagick is installed
- `magick <picture> -resize N%` inside tmux or over ssh, for a picture whose PNG is past the 2 MiB a terminal is sent
- `magick <picture> -crop …` when you zoom in the lightbox; the crops are removed when it closes
- `open` (macOS) or `xdg-open` (Linux) when you press `v` in the lightbox

Decodes are named by content, so a picture seen twice is decoded once.

## Troubleshooting

- **Block symbols in Rex, or in tmux under Ghostty.** Claude Code doesn't know the terminal draws images: set `CLAUDE_CODE_FORCE_TERMINAL_IMAGES=1` (see the table).
- **A blank box where the picture should be.** The terminal was sent a file it can't open. Since 0.2.2, the mod sends the picture's bytes whenever it runs inside tmux or over ssh. Update, and check that tmux has `allow-passthrough on`.
- **Washed-out colours inside tmux.** Claude Code limits itself to 256 colours in tmux. Set `CLAUDE_CODE_TMUX_TRUECOLOR=1`, and tell tmux your terminal has truecolor: `set -as terminal-features "<your $TERM>:RGB"`.
- **No picture under the row.** Nothing could decode it, so the mod leaves the row as Claude Code drew it. Install ImageMagick 7 so that `magick` is on `PATH`.
- **Nothing drawn at all.** Check `claude --version` (2.1.333 or later) and that `/plugin` lists `images` as enabled. Restart Claude Code after an install or update.

## How it works

The mod hooks the transcript rows that hold images (`UserMessage`, `ToolResult`, `ToolGroup`) and draws each picture below the row Claude Code drew. For real pixels it hands Claude Code's `Image` element the picture. On the same machine as the terminal, that's the file's path. Inside tmux or over ssh, it's the PNG's bytes, because a terminal on another machine can't open a path on this one. A PNG past 2 MiB is sent as a smaller PNG of the whole picture, sized to fit. For block symbols it renders the 480-pixel copy into a `Raster` of cells, each one the closest of 24 glyphs (halves, quadrants, eighths) in two colours, averaged in linear light.

## Develop

The mod lives in [`plugins/images/`](plugins/images). Claude Code runs the copy it installs under `~/.claude/plugins/cache/`, so to try a change, load the clone's mod for one session: `claude --plugin-dir plugins/images`.

```bash
claude plugin validate .                      # the marketplace
claude plugin validate plugins/images  # the mod
claude plugin test plugins/images
tsc -p plugins/images --noEmit         # its types folder appears once Claude Code has loaded the mod from there
```

[`examples/make-test-card.sh`](examples/make-test-card.sh) draws [`examples/test-card.png`](examples/test-card.png), the card in the screenshot. Ask Claude to read it.

## Credits

A continuation of [STiXzoOR/claude-inline-images](https://github.com/STiXzoOR/claude-inline-images) (MIT), which wrote the drawing, the decoding and the lightbox.

The rule for where Claude Code draws real pixels follows [jarrodwatts/claude-image-view](https://github.com/jarrodwatts/claude-image-view) (MIT).

## License

[MIT](LICENSE). Changes are in the [changelog](CHANGELOG.md).
