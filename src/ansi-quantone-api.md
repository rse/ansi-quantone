
# ansi-quantone-api(3) -- Recolor ANSI Color Sequences of CLI Commands onto a Toned Palette

## SYNOPSIS

```ts
import { run, stdioTerminal, type Config, type TerminalIO } from "ansi-quantone"

run(config: Config, command: string, args?: string[], terminal?: TerminalIO): Promise<number>
stdioTerminal(): TerminalIO
```

## DESCRIPTION

`ansi-quantone-api`, the API of *Recolor ANSI Color Sequences of CLI
Commands onto a Toned Palette*, runs an arbitrary command-line or
Terminal User Interface (TUI) application inside a Pseudo-Terminal
(PTY) on a terminal, intercepts the ANSI Select Graphic Rendition (SGR)
color escape sequences of its output, and maps every foreground and
background color onto a toned palette with the color quantizer
**Quantone**. It is used by the command-line tool `ansi-quantone`(1).

All explicit colors are recolored: the ANSI basic 8 colors, the bright
8 colors, the 256-color palette, and RGB/truecolor. The RGB values of
the ANSI colors are queried from the terminal (via **OSC 4**), so the
actual color theme of the terminal is honored, with the canonical
**xterm** RGB values as the fallback for all colors not reported. The
recolored colors are always emitted as RGB/truecolor.

The terminal default colors carry no color value of their own. Hence,
their input colors are either given explicitly or queried from the
terminal (via **OSC 10** / **OSC 11**), and then mapped onto the palette
as well. The default foreground is established as an explicit
foreground color at startup and after every SGR 39 (default
foreground), SGR 0 (reset), RIS (full reset), and DECSTR (soft reset).
The default background instead is changed in the terminal itself (via
**OSC 11**), as only this also covers all never written screen cells.
On exit, it is restored to its originally queried color (via **OSC
11**) and then reset (via **OSC 111**), and any default background
changes of the *command* itself are suppressed meanwhile.

If the terminal has a cache file, all answered colors are stored there
(atomically, over the previously cached ones), and if it answers no
color queries at all (e.g. a **tmux** popup), the cached colors are
used instead of the fallbacks.

## API

- `run(`*config*`,` *command*`,` *args*`,` *terminal*`)`:
  Spawns the *command* with its arguments *args* (default: none) in a
  PTY, with the current working directory and environment of the
  process, and recolors its output onto the *terminal* (default:
  `stdioTerminal()`) according to the *config*. It resolves to the
  exit code of the *command*, once it exited and the *terminal* is
  restored again. It rejects with an `Error` on an invalid *config* or
  if the *command* cannot be spawned.

- `stdioTerminal()`:
  Returns the terminal I/O of the process stdio: output is written to
  standard output, input is read from standard input, which is switched
  into raw mode, and the signals `SIGTERM` and `SIGHUP` are forwarded
  to the *command*. Within **tmux** only, its cache file is
  `$XDG_CACHE_HOME/ansi-quantone/colors-tmux-`*key*`.json` (default
  `$XDG_CACHE_HOME`: `~/.cache`), where *key* is derived from the
  **tmux** server socket and client PID, as each client can be a
  different terminal with different colors.

- `Config`:
  The configuration of `run()`, with the following fields:
  `palette` (the palette options `neutral`, `accent`, `shades`,
  `chromatic`, `floor`, `ceiling`, `threshold`, and `shift` of
  **Quantone**), `foreground` and `background` (the input colors of the
  terminal default colors: a color, `"auto"` to query them from the
  terminal, falling back to ANSI color `7` resp. `0`, or `"none"` to
  not recolor them), `contrast` (the minimum lightness contrast of text
  colors in percent, or `0` to disable it, see **CONTRAST GUARD**),
  `reduce` (whether to reduce RGB/truecolor input
  colors onto the perceptually nearest, by **OKLab** distance, of the
  256 ANSI colors before the color mappings), `mappings` (the list of
  color mapping rules, see **COLOR MAPPINGS**), and `debug` (whether to
  enable the debug mode, see **DEBUG MODE**).

- `TerminalIO`:
  The terminal I/O of a run, e.g. the process stdio or a bridge to the
  terminal of a Web UI, with the following fields: `query` (whether the
  terminal answers color queries), `cache` (the optional path of the
  cache file of the queried colors), `columns()` and `rows()` (its current
  size), `write(`*data*`,` *cb*`)` (write output, returning `false` on
  back-pressure), `onDrain(`*cb*`)` (once the output is drained again),
  `onData(`*cb*`)` (on input data), `onResize(`*cb*`)` (on size
  changes), `onSignal(`*cb*`)` (on the termination requests `SIGTERM`
  and `SIGHUP`), `setup()` (switch into raw mode), and `restore()`
  (restore the original mode). The `onData`, `onResize`, and `onSignal`
  functions return a function to unregister the callback again.

A *color* is given in the hex notation `#RRGGBB` or `#RGB`, as an ANSI
color index `0`-`255`, or as an ANSI color name like `blue` or
`brightBlue`. All palette options not given take the defaults of
**Quantone**.

## COLOR MAPPINGS

A color mapping rule has the form `<fg>/<bg> : <fg>/<bg>`, where the
left side is the source foreground/background color pair to match and
the right side is the replacement color pair. The colors are tracked
across all SGR sequences, so a rule always matches the current color
pair. The replacement colors are still mapped onto the palette. All
matching rules are applied in order, so later rules override earlier
ones. The processing order is: reducing (`reduce`), mapping, and
palette mapping.

A color of a rule is one of the following:

- `*`: On the source side, matches any color. On the target side,
  keeps the current color.

- `default`: The terminal default color (SGR 39 / SGR 49).

- An ANSI color index `0`-`255` or an ANSI color name like `blue` or
  `brightBlue`. It matches the ANSI color in all its forms, i.e.,
  `blue`, `4`, SGR 34, and SGR 38;5;4 are the same color.

- A hex color `#RRGGBB` or `#RGB`. It matches RGB/truecolor input
  colors with exactly this value only.

- A range `<from>..<to>` of ANSI color indices (e.g. `232..243`).
  Allowed on the source side only.

- A class `@<family>`, `@<tone>`, or `@<family>.<tone>` (e.g. `@warm`,
  `@light`, or `@cool.dark`), matching all colors except `default` by
  their RGB value (for ANSI colors, as queried from the terminal). The
  family is `grey` (alias `gray`) for colors with a chroma (max minus
  min channel) below 48, `warm` for the hues from 280° to 60°, and
  `cool` for the hues from 60° to 280°. The tone is `dark` for a luma
  (Rec. 709) below 64, `light` for one above 180, and `mid` otherwise.
  Allowed on the source side only.

## CONTRAST GUARD

As **Quantone** maps the foreground and background colors independently,
and as the chromatic ramps cover a narrower lightness range than the
neutral ramp, a recolored text color can lose too much contrast to its
background. With a `contrast` above `0`, the displayed text color (the
foreground, or the background under reverse video, SGR 7) is checked
against the displayed back color: if their **OKLab** lightness
difference is below `contrast` percent, the input color of the text color
is mapped again with its lightness stepped away from the back color, first
keeping and then flipping its polarity, until the contrast is reached
(or else the shade with the highest contrast is used). The result is always
a palette color.

For a default color as the back color, the mapped default color is
used, or else the default color queried from the terminal (via **OSC
10** / **OSC 11**), falling back to ANSI color `7` resp. `0`. A default
color as the text color is guarded only if it is mapped.

## DEBUG MODE

In debug mode (`debug`), the source and target output are additionally
emulated on two virtual screens. The key sequence `CTRL+a d` toggles a
debug overlay, consisting of a debug cursor and an info box. The debug
cursor is a red 3x3 frame with rounded corners around the observed
character, initially in the center of the screen.

The info box in the top-right corner (or in the top-left corner, if the
debug cursor is in the upper-right quadrant of the screen) shows the
position and code point of the observed character, plus its source and
target foreground and background colors, each with a color swatch. For
a source ANSI color, its RGB value as the input of the recoloring is
shown, too.

While the overlay is displayed, the cursor keys move the debug cursor,
a left mouse click positions it, and all other input is discarded. For
this, the mouse click reporting of the terminal is enabled meanwhile,
and the mouse modes of the *command* are restored afterwards. The key
sequences `CTRL+a a` and `CTRL+a CTRL+a` send a literal `CTRL+a` to the
*command*.

The keys are recognized in their legacy encoding as well as in the
encodings of the xterm *modifyOtherKeys* and the *kitty keyboard
protocol*, as enabled by some applications. Inside **tmux**(1) or
**screen**(1) with `CTRL+a` as their prefix key, press `CTRL+a a d`.

## EXAMPLE

```ts
import { run } from "ansi-quantone"

const exitCode = await run({
    palette:    { neutral: "#999999", accent: "#336699", shades: 16 },
    foreground: "auto",
    background: "none",
    contrast:   30,
    reduce:     true,
    mappings:   [ "*/blue : */black" ],
    debug:      false
}, "htop")
```

## SEE ALSO

`ansi-quantone`(1), `quantone`(1), `ansi-recolor`(1)

## AUTHOR

Dr. Ralf S. Engelschall <rse@engelschall.com>

