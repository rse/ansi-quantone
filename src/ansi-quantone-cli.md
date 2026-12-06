
# ansi-quantone(1) -- Recolor ANSI Color Sequences of CLI Commands onto a Toned Palette

## SYNOPSIS

`ansi-quantone`
\[`-h`|`--help`\]
\[`-V`|`--version`\]
\[`-C`|`--config` *config-file*\]
\[`-p`|`--profile` *name*\]
\[`-n`|`--neutral` *color*\]
\[`-a`|`--accent` *color*\]
\[`-s`|`--shades` *count*\]
\[`-c`|`--chromatic` *count*\]
\[`-l`|`--floor` *percent*\]
\[`-u`|`--ceiling` *percent*\]
\[`-t`|`--threshold` *chroma*\]
\[`-S`|`--shift` *degrees*\]
\[`-g`|`--gamma` *factor*\]
\[`-k`|`--contrast` *percent*\]
\[`-F`|`--foreground` *color*|`auto`|`none`\]
\[`-B`|`--background` *color*|`auto`|`none`\]
\[`-r`|`--reduce`\]
\[`-m`|`--map` *mapping*\[`,`...\]\]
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

The command-line tool is a thin wrapper around the `ansi-quantone-api`(3)
API: it determines the configuration from the configuration file and the
command-line options, and then runs the *command* on the terminal of the
process. See `ansi-quantone-api`(3) for the details of the recoloring,
the color mapping rules, the debug mode, and the cache of the queried
terminal colors (used within **tmux** popups). If standard output is not a
terminal (e.g. a pipe), the *command* is run directly, without a PTY and
without any recoloring.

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

- \[`-p`|`--profile` *name*\]:
  Use the profile section *name* of the configuration file, merged
  after the sections `default` and `*`. If no such section exists, only
  `default` and `*` are used (default: `default`).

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

- \[`-g`|`--gamma` *factor*\]:
  The **OKLCH** lightness gamma of the input colors, where a gamma
  above 1 lightens and below 1 darkens the mid-tones, while black and
  white stay fixed (minimum: above 0, default: 1).

- \[`-k`|`--contrast` *percent*\]:
  The minimum **OKLCH** lightness contrast of a recolored text color
  against its displayed background color. A text color below it is
  mapped onto a lighter or darker shade of its palette ramp instead
  (range: 0-100, default: 0, i.e., disabled, recommended: 30).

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

- \[`-r`|`--reduce`\]:
  Reduce all RGB/truecolor input colors onto the perceptually nearest
  of the 256 ANSI colors, before applying the color mappings.

- \[`-m`|`--map` *mapping*\[`,`...\]\]:
  Remap input colors with one or more color *mapping* rules of the form
  `<fg>/<bg> : <fg>/<bg>`. The option can be given multiple times, each
  time with a comma-separated list of rules.

- \[`-d`|`--debug`\]:
  Enable the debug mode, in which the key sequence `CTRL+a d` toggles
  a debug overlay.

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

The configuration file of `ansi-quantone` is a YAML file with a mapping
of profile sections. The effective configuration is created by merging
the sections `default`, `*`, and the profile selected with option `-p`
(if it exists), in this order: later options override earlier ones,
while the color mapping rules `mappings` are accumulated in this order.
All sections are optional.

Each profile section is a mapping of the optional palette options
`neutral`, `accent`, `shades`, `chromatic`, `floor`, `ceiling`,
`threshold`, `shift`, `gamma`, and `contrast`, the optional default color options
`foreground` and `background`, the optional boolean `reduce`, and the
optional list of color mapping rules `mappings`, which correspond to the
command-line options of the same name (resp. `--map`). Other keys are
rejected. The color mapping rules of the command-line are appended to
the ones of the configuration file.

## EXAMPLE

An example configuration file `~/.ansi-quantone.yaml`:

```yaml
default:
    neutral:    "#999999"
    accent:     "#336699"
    shades:     16
    chromatic:  2
    floor:      20
    ceiling:    10
    threshold:  0.04
    shift:      34
    gamma:      1.2
    contrast:   30
    foreground: auto
    background: none
"*":
    reduce:     true
    mappings:
        - "@warm/* : red/*"
        - "232..243/* : default/*"
mc:
    background: auto
    mappings:
        - "*/blue : */black"
```

Example invocations:

```sh
#   run "mc" (Midnight Commander) with the default configuration file
$ ansi-quantone -- mc

#   run "mc" with the "mc" profile of the default configuration file
$ ansi-quantone -p mc -- mc

#   run "ls" with an explicit configuration file
$ ansi-quantone -C ~/.ansi-quantone-dark.yaml -- ls -l --color=always

#   run "htop" with a palette of 8 shades of grey, blue, red, and green
$ ansi-quantone -n "#888" -a "#336699" -s 8 -c 3 -- htop

#   run "vim" with recolored default foreground and background colors
$ ansi-quantone -F auto -B auto -- vim

#   run "tig" with lightened mid-tones and a text contrast of at least 30% lightness
$ ansi-quantone -g 1.2 -k 30 -- tig

#   run "lazygit" with reduced RGB colors and remapped blue backgrounds
$ ansi-quantone -r -m "*/blue : */black" -m "yellow/* : white/*" -- lazygit

#   run "htop" in debug mode to inspect the colors with "CTRL+a d"
$ ansi-quantone -d -- htop
```

## SEE ALSO

`ansi-quantone-api`(3), `quantone`(1), `ansi-recolor`(1)

## AUTHOR

Dr. Ralf S. Engelschall <rse@engelschall.com>

