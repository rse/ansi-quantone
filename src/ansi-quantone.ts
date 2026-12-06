#!/usr/bin/env node
/*!
**  ansi-quantone -- Recolor ANSI Color Sequences of CLI Commands onto a Toned Palette
**  Copyright (c) 2026 Dr. Ralf S. Engelschall <rse@engelschall.com>
**  Licensed under MIT license
*/

import os          from "node:os"
import path        from "node:path"
import fs          from "node:fs"
import process     from "node:process"
import { spawn }   from "node:child_process"

import yargs       from "yargs"
import { hideBin } from "yargs/helpers"
import * as pty    from "node-pty"
import ttyAttr     from "tty-attr"
import YAML        from "yaml"
import { quantone, type QuantoneOptions, type QuantoneColor } from "quantone"

/*  ==== config file parsing ====  */

/*  the palette options and whether their value is a color (or else a number)  */
const optionKeys: Record<keyof QuantoneOptions, boolean> = {
    neutral:   true,
    accent:    true,
    shades:    false,
    chromatic: false,
    floor:     false,
    ceiling:   false,
    threshold: false,
    shift:     false
}

/*  the input color of a terminal default color: a color, "auto" (query terminal), or "none"  */
type DefaultColor = QuantoneColor | "auto" | "none"

/*  the entire configuration  */
type Config = {
    palette:    QuantoneOptions
    foreground: DefaultColor
    background: DefaultColor
}

/*  parse the YAML config file text into the configuration  */
const parseConfig = (text: string): Config => {
    const config: unknown = YAML.parse(text) ?? {}
    if (typeof config !== "object" || Array.isArray(config))
        throw new Error("expected a mapping of palette options")
    const result: Config = { palette: {}, foreground: "auto", background: "none" }
    const options: Record<string, QuantoneColor> = {}
    for (const [ key, val ] of Object.entries(config as Record<string, unknown>)) {
        if (key === "foreground" || key === "background") {
            if (!(typeof val === "number" || typeof val === "string"))
                throw new Error(`invalid value of option "${key}" (expected color, "auto", or "none")`)
            result[key] = val
            continue
        }
        if (!Object.hasOwn(optionKeys, key))
            throw new Error(`unknown option "${key}"`)
        const isColor = optionKeys[key as keyof QuantoneOptions]
        if (!(typeof val === "number" || (isColor && typeof val === "string")))
            throw new Error(`invalid value of option "${key}" (expected ${isColor ? "color" : "number"})`)
        options[key] = val
    }
    result.palette = options as QuantoneOptions
    return result
}

/*  ==== terminal default color query ====  */

/*  query the terminal default colors via OSC 10 (foreground) / OSC 11 (background),
    terminated by a DA1 query which every terminal answers, and return the received
    colors plus all other received input bytes (user type-ahead)  */
const queryColors = (codes: number[]): Promise<{ colors: Map<number, string>, rest: Buffer }> => {
    return new Promise((resolve) => {
        let data = ""
        const finish = () => {
            clearTimeout(timer)
            process.stdin.off("data", onData)
            process.stdin.pause()
            const colors = new Map<number, string>()
            const re = /\x1b\](\d+);rgb:([0-9a-fA-F]{1,4})\/([0-9a-fA-F]{1,4})\/([0-9a-fA-F]{1,4})(?:\x07|\x1b\\)/g
            for (const m of data.matchAll(re)) {
                /*  scale each 1-4 digit hex channel onto 8 bits  */
                const hex = m.slice(2, 5).map((c) =>
                    Math.round(parseInt(c, 16) / (16 ** c.length - 1) * 255).toString(16).padStart(2, "0"))
                colors.set(parseInt(m[1], 10), "#" + hex.join(""))
            }
            const rest = data.replace(re, "").replace(/\x1b\[\?[0-9;]*c/, "")
            resolve({ colors, rest: Buffer.from(rest, "latin1") })
        }
        const onData = (chunk: Buffer) => {
            data += chunk.toString("latin1")
            if (/\x1b\[\?[0-9;]*c/.test(data))
                finish()
        }
        const timer = setTimeout(finish, 1000)
        process.stdin.on("data", onData)
        process.stdin.resume()
        process.stdout.write(codes.map((code) => `\x1b]${code};?\x1b\\`).join("") + "\x1b[c")
    })
}

/*  ==== ANSI SGR color transformation ====  */

/*  the recoloring context  */
type Recolor = {
    options:  QuantoneOptions  /*  palette options                               */
    fgSGR:    number[] | null  /*  SGR parameters of mapped default foreground   */
    bgOSC:    string   | null  /*  OSC 11 sequence of mapped default background  */
    defaults: Buffer           /*  SGR/OSC sequences of both mapped defaults     */
}

/*  map a color onto the palette and return its truecolor SGR parameters  */
const mapColor = (options: QuantoneOptions, color: QuantoneColor, kind: "fg" | "bg"): number[] => {
    const n = parseInt(quantone(options, color).substring(1), 16)
    return [ kind === "fg" ? 38 : 48, 2, (n >> 16) & 0xFF, (n >> 8) & 0xFF, n & 0xFF ]
}

/*  transform an SGR parameter sequence, rewriting all explicit colors onto the palette
    (the default foreground 39 and reset 0 get the mapped default foreground, if any,
    the default background 49 and all non-color attributes are passed through unchanged)  */
const transformSGR = (params: number[], rc: Recolor): number[] => {
    const { options, fgSGR } = rc
    const result: number[] = []
    let i = 0
    while (i < params.length) {
        const p = params[i]
        if (p === 39 && fgSGR !== null) {
            /*  default foreground color: mapped default foreground  */
            result.push(...fgSGR)
            i++
        }
        else if (p === 0 && fgSGR !== null) {
            /*  reset: re-establish the mapped default foreground  */
            result.push(0, ...fgSGR)
            i++
        }
        else if ((p >= 30 && p <= 37) || (p >= 40 && p <= 47)) {
            /*  basic color: ANSI color index 0-7  */
            result.push(...mapColor(options, p % 10, p < 40 ? "fg" : "bg"))
            i++
        }
        else if ((p >= 90 && p <= 97) || (p >= 100 && p <= 107)) {
            /*  bright color: ANSI color index 8-15  */
            result.push(...mapColor(options, p % 10 + 8, p < 100 ? "fg" : "bg"))
            i++
        }
        else if ((p === 38 || p === 48) && params[i + 1] === 5
            && i + 2 < params.length && params[i + 2] <= 255) {
            /*  256-color: ANSI color index 0-255  */
            result.push(...mapColor(options, params[i + 2], p === 38 ? "fg" : "bg"))
            i += 3
        }
        else if ((p === 38 || p === 48) && params[i + 1] === 2
            && i + 4 < params.length && params[i + 2] <= 255 && params[i + 3] <= 255 && params[i + 4] <= 255) {
            /*  RGB/truecolor: hex color "#rrggbb"  */
            const hex = "#" + ((1 << 24) | (params[i + 2] << 16) | (params[i + 3] << 8) | params[i + 4]).toString(16).slice(1)
            result.push(...mapColor(options, hex, p === 38 ? "fg" : "bg"))
            i += 5
        }
        else {
            /*  default color, non-color attribute, or malformed extended color  */
            result.push(p)
            i++
        }
    }
    return result
}

/*  determine whether a string command sets (OSC 11) or resets (OSC 111) the default background  */
const isBgChange = (seq: Buffer): boolean =>
    /^\x1b\](?:11;(?!\?)|111(?:;|\x07|\x1b))/.test(seq.toString("latin1"))

/*  ==== stream processing with partial sequence buffering ====  */

let buf: Buffer = Buffer.alloc(0)

/*  parser states for the escape sequence state machine  */
const S_NORMAL     = 0  /*  plain text, scanning for ESC           */
const S_ESC        = 1  /*  just saw ESC, determining sequence type */
const S_ESC_INTER  = 2  /*  ESC + intermediate bytes (nF sequence) */
const S_CSI_PARAM  = 3  /*  CSI parameter bytes                    */
const S_CSI_INTER  = 4  /*  CSI intermediate bytes                 */
const S_STR_BODY   = 5  /*  string command body (OSC/DCS/APC/PM/SOS) */
const S_STR_ESC    = 6  /*  ESC inside string command (potential ST)  */

/*  process a raw byte chunk through the escape sequence state machine
    (operates on raw bytes so UTF-8 multi-byte sequences are never decoded/buffered;
    ESC and all escape sequence bytes are in the ASCII range 0x00-0x7F which never
    overlaps with UTF-8 continuation bytes 0x80-0xBF, so raw scanning is safe)  */
const processChunk = (chunk: Buffer, rc: Recolor): Buffer => {
    buf = buf.length === 0 ? chunk : Buffer.concat([ buf, chunk ])
    const out: Buffer[] = []
    let i = 0
    let seqStart = -1
    let state = S_NORMAL

    while (i < buf.length) {
        const ch = buf[i]
        switch (state) {
            case S_NORMAL: {
                /*  fast-scan for next ESC byte  */
                const escIdx = buf.indexOf(0x1B, i)
                if (escIdx === -1) {
                    out.push(buf.subarray(i))
                    i = buf.length
                }
                else {
                    if (escIdx > i)
                        out.push(buf.subarray(i, escIdx))
                    seqStart = escIdx
                    state = S_ESC
                    i = escIdx + 1
                }
                break
            }

            case S_ESC:
                if (ch === 0x5B) {
                    /*  "[" → CSI sequence  */
                    state = S_CSI_PARAM
                    i++
                }
                else if (ch === 0x5D || ch === 0x50 || ch === 0x5F
                      || ch === 0x5E || ch === 0x58) {
                    /*  "]" / "P" / "_" / "^" / "X" → string command  */
                    state = S_STR_BODY
                    i++
                }
                else if (ch >= 0x20 && ch <= 0x2F) {
                    /*  intermediate byte → nF escape sequence  */
                    state = S_ESC_INTER
                    i++
                }
                else if (ch >= 0x30 && ch <= 0x7E) {
                    /*  final byte → simple two-byte ESC sequence
                        (after "c" (RIS) re-establish the mapped default colors)  */
                    out.push(buf.subarray(seqStart, i + 1))
                    if (ch === 0x63)
                        out.push(rc.defaults)
                    state = S_NORMAL
                    i++
                }
                else {
                    /*  unexpected byte → flush ESC and re-process  */
                    out.push(buf.subarray(seqStart, seqStart + 1))
                    state = S_NORMAL
                    i = seqStart + 1
                }
                break

            case S_ESC_INTER:
                if (ch >= 0x20 && ch <= 0x2F) {
                    /*  more intermediate bytes  */
                    i++
                }
                else if (ch >= 0x30 && ch <= 0x7E) {
                    /*  final byte → complete nF sequence  */
                    out.push(buf.subarray(seqStart, i + 1))
                    state = S_NORMAL
                    i++
                }
                else {
                    /*  unexpected → flush and re-process  */
                    out.push(buf.subarray(seqStart, i))
                    state = S_NORMAL
                }
                break

            case S_CSI_PARAM:
                if (ch >= 0x30 && ch <= 0x3F) {
                    /*  parameter byte (digits, ";", "?", ">", etc.)  */
                    i++
                }
                else if (ch >= 0x20 && ch <= 0x2F) {
                    /*  intermediate byte  */
                    state = S_CSI_INTER
                    i++
                }
                else if (ch >= 0x40 && ch <= 0x7E) {
                    /*  final byte → CSI sequence complete  */
                    if (ch === 0x6D) {
                        /*  "m" → SGR: transform colors  */
                        const paramStr = buf.subarray(seqStart + 2, i).toString("ascii")
                        if (/^[0-9;]*$/.test(paramStr)) {
                            const params = paramStr === "" ? [ 0 ] : paramStr.split(";").map(Number)
                            const mapped = transformSGR(params, rc)
                            out.push(Buffer.from(`\x1b[${mapped.join(";")}m`))
                        }
                        else
                            out.push(buf.subarray(seqStart, i + 1))
                    }
                    else {
                        /*  DIAGNOSTIC: strip synchronized output BSU/ESU markers  */
                        const csiParams = buf.subarray(seqStart + 2, i).toString("ascii")
                        if (csiParams === "?2026" && (ch === 0x68 || ch === 0x6C)) {
                            /* strip BSU (h) / ESU (l) */
                        }
                        else
                            out.push(buf.subarray(seqStart, i + 1))
                    }
                    state = S_NORMAL
                    i++
                }
                else {
                    /*  unexpected → flush and re-process  */
                    out.push(buf.subarray(seqStart, i))
                    state = S_NORMAL
                }
                break

            case S_CSI_INTER:
                if (ch >= 0x20 && ch <= 0x2F) {
                    /*  more intermediate bytes  */
                    i++
                }
                else if (ch >= 0x40 && ch <= 0x7E) {
                    /*  final byte → CSI sequence complete (non-SGR)
                        (after "CSI ! p" (DECSTR) re-establish the mapped default colors)  */
                    out.push(buf.subarray(seqStart, i + 1))
                    if (ch === 0x70 && buf.subarray(seqStart + 2, i).toString("ascii") === "!")
                        out.push(rc.defaults)
                    state = S_NORMAL
                    i++
                }
                else {
                    /*  unexpected → flush and re-process  */
                    out.push(buf.subarray(seqStart, i))
                    state = S_NORMAL
                }
                break

            case S_STR_BODY:
                if (ch === 0x1B) {
                    /*  ESC inside string command → potential ST  */
                    state = S_STR_ESC
                    i++
                }
                else if (ch === 0x07) {
                    /*  BEL terminates string commands (at least OSC)
                        (suppress default background changes while it is mapped)  */
                    if (rc.bgOSC === null || !isBgChange(buf.subarray(seqStart, i + 1)))
                        out.push(buf.subarray(seqStart, i + 1))
                    state = S_NORMAL
                    i++
                }
                else
                    i++
                break

            case S_STR_ESC:
                if (ch === 0x5C) {
                    /*  "\" → ST (String Terminator) → string command complete
                        (suppress default background changes while it is mapped)  */
                    if (rc.bgOSC === null || !isBgChange(buf.subarray(seqStart, i + 1)))
                        out.push(buf.subarray(seqStart, i + 1))
                    state = S_NORMAL
                    i++
                }
                else {
                    /*  not ST → ESC starts a new sequence (malformed input)  */
                    out.push(buf.subarray(seqStart, i - 1))
                    seqStart = i - 1
                    state = S_ESC
                }
                break
        }
    }

    /*  keep any incomplete escape sequence in the buffer  */
    if (state !== S_NORMAL)
        buf = Buffer.from(buf.subarray(seqStart))
    else
        buf = Buffer.alloc(0)
    return Buffer.concat(out)
}

/*  write a fatal error message and exit  */
const fatalError = (context: string, err?: unknown): never => {
    if (err) {
        const msg = err instanceof Error ? err.message : String(err)
        process.stderr.write(`ansi-quantone: ERROR: ${context}: ${msg}\n`)
    }
    else
        process.stderr.write(`ansi-quantone: ERROR: ${context}\n`)
    process.exit(1)
}

/*  ==== CLI entry point ====  */

const main = async (): Promise<void> => {
    /*  parse command-line arguments  */
    const argv = await yargs(hideBin(process.argv))
        .usage("Usage: $0 " +
            "[-C|--config <config-file>] " +
            "[-n|--neutral <color>] " +
            "[-a|--accent <color>] " +
            "[-s|--shades <count>] " +
            "[-c|--chromatic <count>] " +
            "[-l|--floor <percent>] " +
            "[-u|--ceiling <percent>] " +
            "[-t|--threshold <chroma>] " +
            "[-S|--shift <degrees>] " +
            "[-F|--foreground <color>|auto|none] " +
            "[-B|--background <color>|auto|none] " +
            "[--] " +
            "<command> [<args>...]"
        )
        .option("C", {
            alias:       "config",
            type:        "string",
            description: "path to config file"
        })
        .option("n", {
            alias:       "neutral",
            type:        "string",
            description: "base color of the neutral ramp"
        })
        .option("a", {
            alias:       "accent",
            type:        "string",
            description: "base color of the chromatic ramps"
        })
        .option("s", {
            alias:       "shades",
            type:        "number",
            description: "number of shades per ramp"
        })
        .option("c", {
            alias:       "chromatic",
            type:        "number",
            description: "number of chromatic hue segments"
        })
        .option("l", {
            alias:       "floor",
            type:        "number",
            description: "OKLCH lightness floor of the chromatic ramps in percent"
        })
        .option("u", {
            alias:       "ceiling",
            type:        "number",
            description: "OKLCH lightness inset below white of the chromatic ramps in percent"
        })
        .option("t", {
            alias:       "threshold",
            type:        "number",
            description: "OKLCH chroma below which a color maps onto the neutral ramp"
        })
        .option("S", {
            alias:       "shift",
            type:        "number",
            description: "OKLCH hue rotation of the input colors in degrees"
        })
        .option("F", {
            alias:       "foreground",
            type:        "string",
            description: "input color of the terminal default foreground (or \"auto\" or \"none\")"
        })
        .option("B", {
            alias:       "background",
            type:        "string",
            description: "input color of the terminal default background (or \"auto\" or \"none\")"
        })
        .parserConfiguration({
            "halt-at-non-option": true
        })
        .strict(true)
        .help().alias("h", "help")
        .version().alias("V", "version")
        .parseAsync()
    const configPath = argv.C ?? path.join(os.homedir(), ".ansi-quantone.yaml")
    const appArgs    = argv._
    if (appArgs.length === 0)
        fatalError("no command specified")
    const app      = String(appArgs[0])
    const restArgs = appArgs.slice(1).map(String)

    /*  pass-through mode: without a TTY on stdout, run the application
        directly, as recoloring through a PTY would break piped output  */
    if (!process.stdout.isTTY) {
        const child = spawn(app, restArgs, { stdio: "inherit" })
        for (const signal of [ "SIGTERM", "SIGHUP" ] as const)
            process.on(signal, () => { child.kill(signal) })
        child.on("error", (err) => {
            fatalError(`failed to spawn command "${app}"`, err)
        })
        child.on("exit", (code, signal) => {
            if (signal !== null)
                process.kill(process.pid, signal)
            else
                process.exit(code ?? 1)
        })
        return
    }

    /*  read and parse the config file (an explicitly given one has to exist)  */
    let config: Config = { palette: {}, foreground: "auto", background: "none" }
    if (argv.C !== undefined || fs.existsSync(configPath)) {
        try {
            config = parseConfig(fs.readFileSync(configPath, "utf-8"))
        }
        catch (err: unknown) {
            fatalError(`failed to read and parse config file "${configPath}"`, err)
        }
    }
    const options = config.palette

    /*  let the command-line options override the config file options  */
    if (argv.n !== undefined) options.neutral   = argv.n
    if (argv.a !== undefined) options.accent    = argv.a
    if (argv.s !== undefined) options.shades    = argv.s
    if (argv.c !== undefined) options.chromatic = argv.c
    if (argv.l !== undefined) options.floor     = argv.l
    if (argv.u !== undefined) options.ceiling   = argv.u
    if (argv.t !== undefined) options.threshold = argv.t
    if (argv.S !== undefined) options.shift     = argv.S
    if (argv.F !== undefined) config.foreground = argv.F
    if (argv.B !== undefined) config.background = argv.B

    /*  validate the palette options and explicit default colors once upfront  */
    try {
        quantone(options, 0)
        for (const color of [ config.foreground, config.background ])
            if (color !== "auto" && color !== "none")
                quantone(options, color)
    }
    catch (err: unknown) {
        fatalError("invalid palette options", err)
    }

    /*  switch the terminal into raw mode  */
    if (process.stdin.isTTY) {
        ttyAttr.preserveAttr()
        ttyAttr.setRawMode()
    }

    /*  query the terminal for the default colors which are determined automatically
        (the default background always, to explicitly restore it on exit)  */
    const codes = [
        ...(config.foreground === "auto" ? [ 10 ] : []),
        ...(config.background !== "none" ? [ 11 ] : [])
    ]
    const answer = codes.length > 0 && process.stdin.isTTY ?
        await queryColors(codes) : { colors: new Map<number, string>(), rest: Buffer.alloc(0) }

    /*  determine the recoloring context (with the ANSI colors 7/0 as the fallbacks)  */
    const resolveColor = (color: DefaultColor, code: number, fallback: number): QuantoneColor | null =>
        color === "none" ? null : color === "auto" ? (answer.colors.get(code) ?? fallback) : color
    const fg    = resolveColor(config.foreground, 10, 7)
    const bg    = resolveColor(config.background, 11, 0)
    const fgSGR = fg !== null ? mapColor(options, fg, "fg") : null
    const bgOSC = bg !== null ?
        `\x1b]11;${quantone(options, bg).replace(/^#(..)(..)(..)$/, "rgb:$1/$2/$3")}\x1b\\` : null
    const rc: Recolor = {
        options,
        fgSGR,
        bgOSC,
        defaults: Buffer.from((bgOSC ?? "") + (fgSGR !== null ? `\x1b[${fgSGR.join(";")}m` : ""))
    }

    /*  establish the mapped default colors and reset them again on any exit
        (the background is explicitly restored, as not all terminals support OSC 111)  */
    const bgOrig = answer.colors.get(11)
    const bgReset = (bgOrig !== undefined ?
        `\x1b]11;${bgOrig.replace(/^#(..)(..)(..)$/, "rgb:$1/$2/$3")}\x1b\\` : "") + "\x1b]111\x1b\\"
    process.stdout.write(rc.defaults)
    process.once("exit", () => {
        fs.writeSync(1, (fgSGR !== null ? "\x1b[39m" : "") + (bgOSC !== null ? bgReset : ""))
    })

    /*  spawn the application in a PTY  */
    const term = pty.spawn(app, restArgs, {
        name: process.env["TERM"] ?? "xterm-color",
        cols: process.stdout.columns ?? 80,
        rows: process.stdout.rows    ?? 24,
        cwd:  process.cwd(),
        env:  Object.fromEntries(
            Object.entries(process.env)
                .filter((e): e is [ string, string ] => e[1] !== undefined)),
        encoding: null
    })

    /*  pipe PTY output through color transformation to stdout
        (honoring back-pressure by pausing the PTY until stdout drained)  */
    term.onData((data: Buffer | string) => {
        const chunk = Buffer.isBuffer(data) ? data : Buffer.from(data)
        const transformed = processChunk(chunk, rc)
        if (transformed.length > 0 && !process.stdout.write(transformed)) {
            term.pause()
            process.stdout.once("drain", () => { term.resume() })
        }
    })

    /*  forward termination signals to the application
        (for a regular exit which resets the mapped default colors)  */
    for (const signal of [ "SIGTERM", "SIGHUP" ] as const)
        process.on(signal, () => { term.kill(signal) })

    /*  pipe stdin to the PTY (starting with the type-ahead received during the color query)  */
    if (answer.rest.length > 0)
        term.write(answer.rest)
    process.stdin.on("data", (data: Buffer) => {
        term.write(data)
    })
    process.stdin.resume()

    /*  handle terminal resize  */
    process.stdout.on("resize", () => {
        term.resize(
            process.stdout.columns ?? 80,
            process.stdout.rows    ?? 24
        )
    })

    /*  handle child process exit  */
    term.onExit(({ exitCode }: { exitCode: number }) => {
        if (process.stdin.isTTY)
            ttyAttr.restoreAttr()
        process.stdin.pause()

        /*  flush still pending stdout output before exiting  */
        process.stdout.write("", () => { process.exit(exitCode) })
    })
}
main().catch((err: unknown) => {
    fatalError("unexpected failure", err)
})

