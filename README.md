
ANSI Quantone
=============

**Recolor ANSI Color Sequences of CLI Commands onto a Toned Palette**

[![github (author stars)](https://img.shields.io/github/stars/rse?logo=github&label=author%20stars&color=%233377aa)](https://github.com/rse)
[![github (author followers)](https://img.shields.io/github/followers/rse?label=author%20followers&logo=github&color=%234477aa)](https://github.com/rse)

Abstract
--------

`ansi-quantone`, *Recolor ANSI Color Sequences of CLI Commands onto a
Toned Palette*, is a small command-line tool to recolor the output of an
arbitrary command-line or Terminal User Interface (TUI) application. It
spawns the target *command* inside a Pseudo-Terminal (PTY), intercepts
the ANSI Select Graphic Rendition (SGR) color escape sequences of its
output, and maps every foreground and background color onto a toned
palette with the color quantizer [Quantone](https://github.com/rse/quantone).
Optionally, even the terminal default foreground and background colors
are mapped onto the palette. Before, RGB/truecolor input colors can be
reduced onto the 256 ANSI colors, and input colors can be remapped with
color mapping rules. Additionally, a lightness gamma can lighten or darken
the mid-tones, and a contrast guard can ensure a minimum lightness
contrast between text and background colors.

The palette options of **Quantone** can be given on the command-line or
in a configuration file in YAML format, grouped into profiles. If standard output is not a
terminal (e.g. a pipe), the *command* is run directly, without a PTY and
without any recoloring.

Installation
------------

```
$ npm install -g ansi-quantone
```

Usage
-----

See the Unix manual pages [ansi-quantone(1)](src/ansi-quantone-cli.md) for the documentation of the
`ansi-quantone` command and [ansi-quantone-api(3)](src/ansi-quantone-api.md) for the documentation
of its underlying API.

License
-------

Copyright &copy; 2026 Dr. Ralf S. Engelschall (http://engelschall.com/)<br/>
Licensed under [MIT](https://spdx.org/licenses/MIT)

