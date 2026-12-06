
# ansi-quantone(1) -- Recolor ANSI Color Sequences of CLI Commands onto a Toned Palette

## SYNOPSIS

`ansi-quantone`
\[`-h`|`--help`\]
\[`-V`|`--version`\]
\[`-C`|`--config` *config-file*\]
\[`-n`|`--neutral` *color*\]
\[`-a`|`--accent` *color*\]
\[`-s`|`--shades` *count*\]
\[`-c`|`--chromatic` *count*\]
\[`-l`|`--floor` *percent*\]
\[`-u`|`--ceiling` *percent*\]
\[`-t`|`--threshold` *chroma*\]
\[`-S`|`--shift` *degrees*\]
\[`-F`|`--foreground` *color*|`auto`|`none`\]
\[`-B`|`--background` *color*|`auto`|`none`\]
\[`-d`|`--debug`\]
\[`--`\]
*command* \[*args* \[...\]\]

## DESCRIPTION

`ansi-quantone`, *Recolor ANSI Color Sequences of CLI Commands onto a
Toned Palette*, is a small command-line tool to recolor the output of an
arbitrary command-line or Terminal User Interface (TUI) application. It
spawns the target *command* inside a Pseudo-Terminal (PTY), intercepts
the ANSI Select Graphic Rendition (SGR) color escape sequences of its
output, and maps every foreground and background color onto a toned
palette with the color quantizer **Quantone**.

The palette consists of one *neutral* ramp and *N* chromatic ramps, each
with the same number of *shades*. This way, the colors of any terminal
application are reduced to an unobtrusive and uniform color scheme,
without modifying the application itself.

All explicit colors are recolored: the ANSI basic 8 colors, the bright
8 colors, the 256-color palette, and RGB/truecolor. The RGB values of
the ANSI colors are queried from the terminal (via **OSC 4**), so the
actual color theme of the terminal is honored, with the canonical
**xterm** RGB values as the fallback for all colors not reported. The
recolored colors are always emitted as RGB/truecolor. If standard
output is not a terminal (e.g. a pipe), the *command* is run directly,
without a PTY and without any recoloring.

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

## OPTIONS

The following command-line options and arguments exist:

- \[`-h`|`--help`\]:
  Show program usage information only.

- \[`-V`|`--version`\]:
  Show program version information only.

- \[`-C`|`--config` *config-file*\]:
  Read the palette options from the YAML *config-file*, which then has
  to exist. The default is `~/.ansi-quantone.yaml` (in the user's home
  directory), which is read only if it exists.

- \[`-n`|`--neutral` *color*\]:
  The base color of the neutral ramp (default: `#999999`).

- \[`-a`|`--accent` *color*\]:
  The base color of the chromatic ramps (default: `#336699`).

- \[`-s`|`--shades` *count*\]:
  The number of shades per ramp (minimum: 2, default: 16).

- \[`-c`|`--chromatic` *count*\]:
  The number of chromatic hue segments (minimum: 1, default: 2).

- \[`-l`|`--floor` *percent*\]:
  The **OKLCH** lightness floor of the chromatic ramps
  (minimum: 0, default: 20).

- \[`-u`|`--ceiling` *percent*\]:
  The **OKLCH** lightness inset below white of the chromatic ramps
  (minimum: 0, default: 10, with floor plus ceiling below 100).

- \[`-t`|`--threshold` *chroma*\]:
  The **OKLCH** chroma below which a color maps onto the neutral ramp
  (minimum: 0, default: 0.04).

- \[`-S`|`--shift` *degrees*\]:
  The **OKLCH** hue rotation of the input colors
  (range: -180...180, default: 34).

- \[`-F`|`--foreground` *color*|`auto`|`none`\]:
  The input color of the terminal default foreground, which is
  mapped onto the palette. With `auto`, it is queried from the
  terminal, falling back to ANSI color `7`. With `none`, the default
  foreground is not recolored at all (default: `auto`).

- \[`-B`|`--background` *color*|`auto`|`none`\]:
  The input color of the terminal default background, which is
  mapped onto the palette. With `auto`, it is queried from the
  terminal, falling back to ANSI color `0`. With `none`, the default
  background is not recolored at all (default: `none`).

- \[`-d`|`--debug`\]:
  Enable the debug mode, in which the key sequence `CTRL+a d` toggles
  a debug overlay. See section **DEBUG MODE** below.

- *command* \[*args* \[...\]\]:
  The target application to spawn inside the PTY, followed by its
  optional arguments. Use `--` to separate `ansi-quantone` options
  from the target command if the command starts with a hyphen.

A *color* is given in the hex notation `#RRGGBB` or `#RGB`, as an ANSI
color index `0`-`255`, or as an ANSI color name like `blue` or
`brightBlue`. The palette options given on the command-line override the
ones of the configuration file, and all options not given at all take
the defaults of **Quantone**.

## CONFIGURATION

The configuration file of `ansi-quantone` is a YAML file with a single
mapping of the optional palette options `neutral`, `accent`, `shades`,
`chromatic`, `floor`, `ceiling`, `threshold`, and `shift`, and the optional default color
options `foreground` and `background`, which correspond to the
command-line options of the same name. Other keys are rejected.

## DEBUG MODE

In debug mode (option `-d`), the source and target output are
additionally emulated on two virtual screens. The key sequence `CTRL+a
d` toggles a debug overlay, consisting of a debug cursor and an info
box. The debug cursor is a red 3x3 frame with rounded corners around
the observed character, initially in the center of the screen.

The info box in the top-right corner (or in the top-left corner, if the
debug cursor is in the upper-right quadrant of the screen) shows the
position and code point of
the observed character, plus its source and target foreground and
background colors, each with a color swatch. For a source ANSI color,
its RGB value as the input of the recoloring is shown, too.

While the overlay is displayed, the cursor keys move the debug cursor,
a left mouse click positions it, and all other input is discarded. For
this, the mouse click reporting of the terminal is enabled meanwhile,
and the mouse modes of the *command* are restored afterwards. The key sequences `CTRL+a a` and
`CTRL+a CTRL+a` send a literal `CTRL+a` to the *command*.

The keys are recognized in their legacy encoding as well as in the
encodings of the xterm *modifyOtherKeys* and the *kitty keyboard
protocol*, as enabled by some applications. Inside **tmux**(1) or
**screen**(1) with `CTRL+a` as their prefix key, press `CTRL+a a d`.

## EXAMPLE

An example configuration file `~/.ansi-quantone.yaml`:

```yaml
neutral:    "#999999"
accent:     "#336699"
shades:     16
chromatic:  2
floor:      20
ceiling:    10
threshold:  0.04
shift:      34
foreground: auto
background: none
```

Example invocations:

```sh
#   run "mc" (Midnight Commander) with the default configuration file
$ ansi-quantone -- mc

#   run "ls" with an explicit configuration file
$ ansi-quantone -C ~/.ansi-quantone-dark.yaml -- ls -l --color=always

#   run "htop" with a palette of 8 shades of grey, blue, red, and green
$ ansi-quantone -n "#888" -a "#336699" -s 8 -c 3 -- htop

#   run "vim" with recolored default foreground and background colors
$ ansi-quantone -F auto -B auto -- vim

#   run "htop" in debug mode to inspect the colors with "CTRL+a d"
$ ansi-quantone -d -- htop
```

## SEE ALSO

`quantone`(1), `ansi-recolor`(1)

## AUTHOR

Dr. Ralf S. Engelschall <rse@engelschall.com>

