/*!
**  ansi-quantone -- Recolor ANSI Color Sequences of CLI Commands onto a Toned Palette
**  Copyright (c) 2026 Dr. Ralf S. Engelschall <rse@engelschall.com>
**  Licensed under MIT license
*/

import process     from "node:process"

import * as pty    from "node-pty"
import { quantone, type QuantoneOptions, type QuantoneColor } from "quantone"

import type { DefaultColor, Config, TerminalIO }                from "./ansi-quantone-api-types.js"
import { xtermColors, queryColors, loadColors, saveColors, stdioTerminal } from "./ansi-quantone-api-terminal.js"
import { type ColorMapping, parseMapping, colorToHex }          from "./ansi-quantone-api-mapping.js"
import { rgbToOKLab }                                           from "./ansi-quantone-api-color.js"
import { type Recolor, hexSGR, guardContrast, resetColors }     from "./ansi-quantone-api-sgr.js"
import { processChunk }                                         from "./ansi-quantone-api-stream.js"
import { type Debug, mouseModes, debugFeed, debugInput }        from "./ansi-quantone-api-debug.js"

export type { QuantoneOptions, QuantoneColor, DefaultColor, Config, TerminalIO }
export { stdioTerminal }

/*  ==== API entry point ====  */

/*  run a command in a PTY on a terminal and recolor its output according to a configuration,
    and resolve to the exit code of the command once it exited  */
export const run = async (config: Config, command: string, args: string[] = [],
    terminal: TerminalIO = stdioTerminal()): Promise<number> => {
    const options = config.palette

    /*  validate the palette options and explicit default colors once upfront  */
    try {
        quantone(options, 0)
        for (const color of [ config.foreground, config.background ])
            if (color !== "auto" && color !== "none")
                quantone(options, color)
    }
    catch (err: unknown) {
        throw new Error(`invalid palette options: ${err instanceof Error ? err.message : String(err)}`)
    }
    if (!Number.isFinite(config.contrast) || config.contrast < 0 || config.contrast > 100)
        throw new Error(`invalid contrast "${config.contrast}" (expected number 0-100)`)

    /*  parse the color mappings  */
    const mappings: ColorMapping[] = []
    for (const text of config.mappings) {
        try {
            mappings.push(parseMapping(text))
        }
        catch (err: unknown) {
            throw new Error(`invalid color mapping "${text}": ${err instanceof Error ? err.message : String(err)}`)
        }
    }

    /*  switch the terminal into raw mode  */
    terminal.setup()

    /*  query the terminal for its ANSI colors and the default colors which are determined
        automatically (the default background always, to explicitly restore it on exit,
        and both always for guarding the contrast against them)  */
    const codes = [
        ...Array.from({ length: 256 }, (_, i) => `4;${i}`),
        ...(config.foreground === "auto" || config.contrast > 0 ? [ "10" ] : []),
        ...(config.background !== "none" || config.contrast > 0 ? [ "11" ] : [])
    ]
    const answer = terminal.query ?
        await queryColors(terminal, codes) : { colors: new Map<string, string>(), rest: Buffer.alloc(0) }

    /*  cache the answered colors, or fall back to the cached colors if none were answered
        (e.g. in a tmux popup, which answers no color queries at all)  */
    if (terminal.cache !== undefined) {
        if (answer.colors.size > 0)
            saveColors(terminal.cache, answer.colors)
        else
            answer.colors = loadColors(terminal.cache)
    }

    /*  determine the recoloring context (with the canonical xterm values as the fallbacks
        of the ANSI colors, and the ANSI colors 7/0 as the fallbacks of the default colors)  */
    const ansi = xtermColors.map((hex, i) => answer.colors.get(`4;${i}`) ?? hex)
    const resolveColor = (color: DefaultColor, code: string, fallback: number): QuantoneColor | null =>
        color === "none" ? null : color === "auto" ? (answer.colors.get(code) ?? ansi[fallback]) : color
    const fg    = resolveColor(config.foreground, "10", 7)
    const bg    = resolveColor(config.background, "11", 0)
    const bgOSC = bg !== null ?
        `\x1b]11;${quantone(options, bg).replace(/^#(..)(..)(..)$/, "rgb:$1/$2/$3")}\x1b\\` : null
    const rc: Recolor = {
        options,
        contrast: config.contrast / 100,
        fgSGR:    null,
        bgOSC,
        defaults: Buffer.alloc(0),
        fgSrc:    fg !== null ? colorToHex(fg, ansi) : null,
        bgSrc:    bg !== null ? colorToHex(bg, ansi) : null,
        fgOut:    fg !== null ? quantone(options, fg) : (answer.colors.get("10") ?? ansi[7]),
        bgOut:    bg !== null ? quantone(options, bg) : (answer.colors.get("11") ?? ansi[0]),
        ansi,
        lab:      config.reduce ? ansi.map((hex) => rgbToOKLab(parseInt(hex.substring(1), 16))) : null,
        reduced:  new Map<number, number>(),
        guarded:  new Map<string, string>(),
        mappings,
        src:      { fg: { type: "default" }, bg: { type: "default" } },
        dst:      { fg: "39", bg: "49" },
        inverse:  false,
        buf:      Buffer.alloc(0)
    }

    /*  determine the mapped default foreground (with its contrast guarded against the
        default background) and the sequences establishing both mapped default colors  */
    const fgSGR = rc.fgSrc !== null ? hexSGR(guardContrast(rc, rc.fgSrc, rc.fgOut, rc.bgOut), "fg") : null
    rc.fgSGR    = fgSGR
    rc.defaults = Buffer.from((bgOSC ?? "") + (fgSGR !== null ? `\x1b[${fgSGR.join(";")}m` : ""))
    resetColors(rc)

    /*  establish the mapped default colors and reset them again on exit
        (the background is explicitly restored, as not all terminals support OSC 111)  */
    const bgOrig = answer.colors.get("11")
    const bgReset = (bgOrig !== undefined ?
        `\x1b]11;${bgOrig.replace(/^#(..)(..)(..)$/, "rgb:$1/$2/$3")}\x1b\\` : "") + "\x1b]111\x1b\\"
    const reset = (fgSGR !== null ? "\x1b[39m" : "") + (bgOSC !== null ? bgReset : "")
    terminal.write(rc.defaults)

    /*  create the debug mode context with the emulated source and target screens
        (where the target screen starts with the mapped default colors, too, and
        where the terminal emulator is loaded in debug mode only)  */
    const xterm  = config.debug ? (await import("@xterm/headless")).default : null
    const screen = (xt: NonNullable<typeof xterm>) => new xt.Terminal({
        cols:             terminal.columns(),
        rows:             terminal.rows(),
        scrollback:       0,
        allowProposedApi: true
    })
    const dbg: Debug | null = xterm === null ? null : {
        src:     screen(xterm),
        dst:     screen(xterm),
        pending: 0,
        prefix:  null,
        active:  false,
        x:       0,
        y:       0,
        covered: new Set<number>(),
        full:    false,
        ansi,
        hints:   {
            srcfg: fg !== null ? String(fg) : "",
            srcbg: bg !== null ? String(bg) : "",
            dstfg: "",
            dstbg: bg !== null ? quantone(options, bg) : ""
        },
        mouse:   new Map<number, boolean>(),
        mouseOn: false,
        output:  terminal
    }
    if (dbg !== null) {
        debugFeed(dbg, Buffer.alloc(0), rc.defaults)

        /*  track the mouse modes of the command (for restoring them after the debug overlay)  */
        for (const final of [ "h", "l" ]) {
            dbg.dst.parser.registerCsiHandler({ prefix: "?", final }, (params) => {
                for (const param of params)
                    if (typeof param === "number" && mouseModes.includes(param))
                        dbg.mouse.set(param, final === "h")
                return false
            })
        }
    }

    /*  spawn the command in a PTY
        (on failure, reset the mapped default colors and restore the terminal again)  */
    let term: pty.IPty
    try {
        term = pty.spawn(command, args, {
            name: process.env["TERM"] ?? "xterm-color",
            cols: terminal.columns(),
            rows: terminal.rows(),
            cwd:  process.cwd(),
            env:  Object.fromEntries(
                Object.entries(process.env)
                    .filter((e): e is [ string, string ] => e[1] !== undefined)),
            encoding: null
        })
    }
    catch (err: unknown) {
        terminal.write(reset)
        terminal.restore()
        throw new Error(`failed to spawn command "${command}": ${err instanceof Error ? err.message : String(err)}`)
    }

    /*  pipe PTY output through color transformation to the terminal
        (honoring back-pressure by pausing the PTY until the terminal drained)  */
    term.onData((data: Buffer | string) => {
        const chunk = Buffer.isBuffer(data) ? data : Buffer.from(data)
        const transformed = processChunk(chunk, rc)
        if (dbg !== null)
            debugFeed(dbg, chunk, transformed)
        if (transformed.length > 0 && !terminal.write(transformed)) {
            term.pause()
            terminal.onDrain(() => { term.resume() })
        }
    })

    /*  forward termination signals to the command
        (for a regular exit which resets the mapped default colors)  */
    const offSignal = terminal.onSignal((signal) => { term.kill(signal) })

    /*  pipe the terminal input to the PTY (starting with the type-ahead received during the color query)  */
    if (answer.rest.length > 0)
        term.write(answer.rest)
    const offData = terminal.onData((data: Buffer) => {
        if (dbg !== null)
            debugInput(dbg, data, (bytes) => { term.write(bytes) })
        else
            term.write(data)
    })

    /*  handle terminal resize (of the emulated screens in debug mode, too)  */
    const offResize = terminal.onResize(() => {
        const cols = terminal.columns()
        const rows = terminal.rows()
        term.resize(cols, rows)
        if (dbg !== null) {
            dbg.src.resize(cols, rows)
            dbg.dst.resize(cols, rows)
        }
    })

    /*  handle command exit: restore the terminal, reset the mapped default colors
        (and the debug mouse mode), and resolve once all pending output is flushed  */
    return new Promise((resolve) => {
        term.onExit(({ exitCode }: { exitCode: number }) => {
            offData()
            offResize()
            offSignal()
            terminal.restore()
            terminal.write((dbg?.mouseOn ? "\x1b[?1000l\x1b[?1006l" : "") + reset, () => { resolve(exitCode) })
        })
    })
}

