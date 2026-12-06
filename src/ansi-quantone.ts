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
import type { Terminal, IBufferCell } from "@xterm/headless"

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
    reduce:     boolean
    mappings:   string[]
}

/*  parse the YAML config file text into the configuration of a profile, by merging
    its profile sections "default", "*", and the profile (if existing), in this order
    (where later options override earlier ones and color mappings are accumulated)  */
const parseConfig = (text: string, profile: string): Config => {
    const config: unknown = YAML.parse(text) ?? {}
    if (typeof config !== "object" || Array.isArray(config))
        throw new Error("expected a mapping of profile sections")
    const sections = config as Record<string, unknown>
    for (const [ name, section ] of Object.entries(sections))
        if (section !== null && (typeof section !== "object" || Array.isArray(section)))
            throw new Error(`invalid profile section "${name}" (expected mapping of options)`)
    const result: Config = { palette: {}, foreground: "auto", background: "none", reduce: false, mappings: [] }
    const options: Record<string, QuantoneColor> = {}
    for (const name of new Set([ "default", "*", profile ])) {
        const section = (Object.hasOwn(sections, name) ? sections[name] : null) ?? {}
        for (const [ key, val ] of Object.entries(section as Record<string, unknown>)) {
            if (key === "foreground" || key === "background") {
                if (!(typeof val === "number" || typeof val === "string"))
                    throw new Error(`invalid value of option "${key}" in section "${name}" (expected color, "auto", or "none")`)
                result[key] = val
                continue
            }
            if (key === "reduce") {
                if (typeof val !== "boolean")
                    throw new Error(`invalid value of option "${key}" in section "${name}" (expected boolean)`)
                result.reduce = val
                continue
            }
            if (key === "mappings") {
                if (!(Array.isArray(val) && val.every((v) => typeof v === "string")))
                    throw new Error(`invalid value of option "${key}" in section "${name}" (expected list of color mappings)`)
                result.mappings.push(...val)
                continue
            }
            if (!Object.hasOwn(optionKeys, key))
                throw new Error(`unknown option "${key}" in section "${name}"`)
            const isColor = optionKeys[key as keyof QuantoneOptions]
            if (!(typeof val === "number" || (isColor && typeof val === "string")))
                throw new Error(`invalid value of option "${key}" in section "${name}" (expected ${isColor ? "color" : "number"})`)
            options[key] = val
        }
    }
    result.palette = options as QuantoneOptions
    return result
}

/*  ==== terminal color query ====  */

/*  the canonical xterm RGB values of the ANSI colors 0-255
    (the fallbacks for the colors not reported by the terminal)  */
const xtermColors = Array.from({ length: 256 }, (_, i): string => {
    const level = (v: number) => v === 0 ? 0 : 55 + 40 * v
    let n: number
    if (i < 16)
        n = [ 0x000000, 0xcd0000, 0x00cd00, 0xcdcd00, 0x0000ee, 0xcd00cd, 0x00cdcd, 0xe5e5e5,
            0x7f7f7f, 0xff0000, 0x00ff00, 0xffff00, 0x5c5cff, 0xff00ff, 0x00ffff, 0xffffff ][i]
    else if (i < 232)
        n = (level(Math.floor((i - 16) / 36)) << 16) | (level(Math.floor((i - 16) / 6) % 6) << 8) | level((i - 16) % 6)
    else
        n = (8 + 10 * (i - 232)) * 0x010101
    return "#" + n.toString(16).padStart(6, "0")
})

/*  query the terminal colors via OSC 4 (ANSI color "4;<n>"), OSC 10 (default foreground
    "10"), and OSC 11 (default background "11"), terminated by a DA1 query which every
    terminal answers, and return the received colors plus all other received input bytes  */
const queryColors = (codes: string[]): Promise<{ colors: Map<string, string>, rest: Buffer }> => {
    return new Promise((resolve) => {
        let data = ""
        const finish = () => {
            clearTimeout(timer)
            process.stdin.off("data", onData)
            process.stdin.pause()
            const colors = new Map<string, string>()
            const re = /\x1b\]((?:4;)?\d+);rgb:([0-9a-fA-F]{1,4})\/([0-9a-fA-F]{1,4})\/([0-9a-fA-F]{1,4})(?:\x07|\x1b\\)/g
            for (const m of data.matchAll(re)) {
                /*  scale each 1-4 digit hex channel onto 8 bits  */
                const hex = m.slice(2, 5).map((c) =>
                    Math.round(parseInt(c, 16) / (16 ** c.length - 1) * 255).toString(16).padStart(2, "0"))
                colors.set(m[1], "#" + hex.join(""))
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

/*  ==== color mapping rules ====  */

/*  an input color: the terminal default color, an ANSI color index 0-255, or an RGB/truecolor value  */
type InputColor =
    | { type: "default" }
    | { type: "index", index: number }
    | { type: "rgb",   rgb:   number }

/*  a color of a mapping rule (ranges and classes on the source side only)  */
type ColorSpec =
    | InputColor
    | { type: "wildcard" }
    | { type: "range", from: number, to: number }
    | { type: "class", family: string | null, tone: string | null }

/*  a color mapping rule "<fg>/<bg> : <fg>/<bg>"  */
type ColorMapping = { fromFg: ColorSpec, fromBg: ColorSpec, toFg: ColorSpec, toBg: ColorSpec }

/*  the lower-case ANSI color names onto their index (as in Quantone)  */
const colorNames = new Map<string, number>([ [ "gray", 8 ], [ "grey", 8 ] ])
const baseNames  = [ "black", "red", "green", "yellow", "blue", "magenta", "cyan", "white" ]
for (let i = 0; i < baseNames.length; i++) {
    colorNames.set(baseNames[i], i)
    colorNames.set(`bright${baseNames[i]}`, i + 8)
    colorNames.set(`${baseNames[i]}bright`, i + 8)
}

/*  parse a color of a mapping rule  */
const parseColorSpec = (spec: string, target: boolean): ColorSpec => {
    if (spec === "*")
        return { type: "wildcard" }
    if (spec === "default")
        return { type: "default" }
    const hex = spec.match(/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/)
    if (hex !== null) {
        let n = parseInt(hex[1], 16)
        if (hex[1].length === 3)
            n = ((n & 0xF00) * 0x1100) | ((n & 0x0F0) * 0x110) | ((n & 0x00F) * 0x11)
        return { type: "rgb", rgb: n }
    }
    if (/^\d{1,3}$/.test(spec) && parseInt(spec, 10) <= 255)
        return { type: "index", index: parseInt(spec, 10) }
    const index = colorNames.get(spec.toLowerCase())
    if (index !== undefined)
        return { type: "index", index }
    const range = spec.match(/^(\d{1,3})\.\.(\d{1,3})$/)
    if (!target && range !== null) {
        const from = parseInt(range[1], 10)
        const to   = parseInt(range[2], 10)
        if (from <= to && to <= 255)
            return { type: "range", from, to }
    }
    const cls = spec.match(/^@(?:(warm|cool|grey|gray)(?:\.(dark|mid|light))?|(dark|mid|light))$/)
    if (!target && cls !== null)
        return { type: "class", family: cls[1] === "gray" ? "grey" : (cls[1] ?? null), tone: cls[2] ?? cls[3] ?? null }
    throw new Error(`invalid ${target ? "target" : "source"} color "${spec}"`)
}

/*  parse a color mapping rule "<fg>/<bg> : <fg>/<bg>"  */
const parseMapping = (text: string): ColorMapping => {
    const m = text.match(/^\s*([^\s/:]+)\/([^\s/:]+)\s*:\s*([^\s/:]+)\/([^\s/:]+)\s*$/)
    if (m === null)
        throw new Error("expected \"<fg>/<bg> : <fg>/<bg>\"")
    return {
        fromFg: parseColorSpec(m[1], false),
        fromBg: parseColorSpec(m[2], false),
        toFg:   parseColorSpec(m[3], true),
        toBg:   parseColorSpec(m[4], true)
    }
}

/*  classify an RGB color into its hue family and lightness tone (as in "ansi-recolor"):
    colors with a chroma below 48 are "grey", the others "warm" (hue 280°-60°: magenta, red,
    orange, yellow) or "cool" (hue 60°-280°: green, cyan, blue, violet), and their luma
    (Rec. 709) yields the tone "dark" (below 64), "light" (above 180), or "mid"  */
const classifyColor = (rgb: number): { family: string, tone: string } => {
    const r    = (rgb >> 16) & 0xFF
    const g    = (rgb >> 8) & 0xFF
    const b    = rgb & 0xFF
    const max  = Math.max(r, g, b)
    const min  = Math.min(r, g, b)
    const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b
    const tone = luma < 64 ? "dark" : luma > 180 ? "light" : "mid"
    if (max - min < 48)
        return { family: "grey", tone }
    let hue: number
    if (max === r)
        hue = (60 * (g - b) / (max - min) + 360) % 360
    else if (max === g)
        hue = 60 * (b - r) / (max - min) + 120
    else
        hue = 60 * (r - g) / (max - min) + 240
    return { family: hue <= 60 || hue >= 280 ? "warm" : "cool", tone }
}

/*  convert an RGB color into the perceptual OKLab color space  */
const rgbToOKLab = (rgb: number): [ number, number, number ] => {
    const [ r, g, b ] = [ rgb >> 16, rgb >> 8, rgb ].map((v) => {
        const c = (v & 0xFF) / 255
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
    })
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
    return [
        0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
        1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
        0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s
    ]
}

/*  ==== ANSI SGR color transformation ====  */

/*  the recoloring context  */
type Recolor = {
    options:  QuantoneOptions                      /*  palette options                                */
    fgSGR:    number[] | null                      /*  SGR parameters of mapped default foreground    */
    bgOSC:    string   | null                      /*  OSC 11 sequence of mapped default background   */
    defaults: Buffer                               /*  SGR/OSC sequences of both mapped defaults      */
    ansi:     string[]                             /*  RGB colors of the ANSI colors 0-255            */
    lab:      [ number, number, number ][] | null  /*  OKLab colors of the ANSI colors (if reducing)  */
    reduced:  Map<number, number>                  /*  cache of RGB colors reduced onto ANSI colors   */
    mappings: ColorMapping[]                       /*  color mapping rules                            */
    src:      { fg: InputColor, bg: InputColor }   /*  current source colors (after reduction)        */
    dst:      { fg: InputColor, bg: InputColor }   /*  current target colors (after mapping)          */
}

/*  map a color onto the palette and return its truecolor SGR parameters  */
const mapColor = (options: QuantoneOptions, color: QuantoneColor, kind: "fg" | "bg"): number[] => {
    const n = parseInt(quantone(options, color).substring(1), 16)
    return [ kind === "fg" ? 38 : 48, 2, (n >> 16) & 0xFF, (n >> 8) & 0xFF, n & 0xFF ]
}

/*  reduce an RGB color onto the perceptually nearest ANSI color index  */
const reduceColor = (rc: Recolor, lab: [ number, number, number ][], rgb: number): number => {
    let index = rc.reduced.get(rgb)
    if (index === undefined) {
        const [ L, A, B ] = rgbToOKLab(rgb)
        let best = Infinity
        index = 0
        for (let i = 0; i < lab.length; i++) {
            const d = (L - lab[i][0]) ** 2 + (A - lab[i][1]) ** 2 + (B - lab[i][2]) ** 2
            if (d < best) {
                best  = d
                index = i
            }
        }
        if (rc.reduced.size >= 4096)
            rc.reduced.clear()
        rc.reduced.set(rgb, index)
    }
    return index
}

/*  check whether a color of a mapping rule matches an input color  */
const matchColor = (rc: Recolor, spec: ColorSpec, color: InputColor): boolean => {
    switch (spec.type) {
        case "wildcard": return true
        case "default":  return color.type === "default"
        case "index":    return color.type === "index" && color.index === spec.index
        case "rgb":      return color.type === "rgb"   && color.rgb   === spec.rgb
        case "range":    return color.type === "index" && color.index >= spec.from && color.index <= spec.to
        case "class": {
            if (color.type === "default")
                return false
            const cls = classifyColor(color.type === "index" ? parseInt(rc.ansi[color.index].substring(1), 16) : color.rgb)
            return (spec.family === null || spec.family === cls.family)
                && (spec.tone   === null || spec.tone   === cls.tone)
        }
    }
}

/*  check whether two input colors are the same  */
const sameColor = (a: InputColor, b: InputColor): boolean =>
    (a.type === "default" && b.type === "default")
    || (a.type === "index" && b.type === "index" && a.index === b.index)
    || (a.type === "rgb"   && b.type === "rgb"   && a.rgb   === b.rgb)

/*  map an input color onto the palette and return its SGR parameters
    (where the default foreground gets the mapped default foreground, if any)  */
const colorSGR = (rc: Recolor, color: InputColor, kind: "fg" | "bg"): number[] => {
    if (color.type === "default")
        return kind === "fg" ? (rc.fgSGR ?? [ 39 ]) : [ 49 ]
    const hex = color.type === "index" ? rc.ansi[color.index] : "#" + color.rgb.toString(16).padStart(6, "0")
    return mapColor(rc.options, hex, kind)
}

/*  reset the current source and target colors to the terminal default colors  */
const resetColors = (rc: Recolor): void => {
    rc.src = { fg: { type: "default" }, bg: { type: "default" } }
    rc.dst = { fg: { type: "default" }, bg: { type: "default" } }
}

/*  transform an SGR parameter sequence, rewriting all colors onto the palette:
    track the current source colors (with RGB colors optionally reduced onto ANSI colors),
    apply the mapping rules (last match wins), and emit the target colors after all
    non-color attributes (which are passed through unchanged) -- the colors set by
    the sequence always, the other ones only if their mapping changed  */
const transformSGR = (params: number[], rc: Recolor): number[] => {
    const result: number[] = []
    const set = { fg: false, bg: false }
    let changed = false
    const setColor = (kind: "fg" | "bg", color: InputColor) => {
        rc.src[kind] = color
        set[kind]    = true
        changed      = true
    }
    let i = 0
    while (i < params.length) {
        const p = params[i]
        if (p === 0) {
            /*  reset: re-establish the mapped default foreground, if any  */
            result.push(0)
            resetColors(rc)
            set.fg  = rc.fgSGR !== null
            set.bg  = false
            changed = true
            i++
        }
        else if (p === 39 || p === 49) {
            /*  default color  */
            setColor(p === 39 ? "fg" : "bg", { type: "default" })
            i++
        }
        else if ((p >= 30 && p <= 37) || (p >= 40 && p <= 47)) {
            /*  basic color: ANSI color index 0-7  */
            setColor(p < 40 ? "fg" : "bg", { type: "index", index: p % 10 })
            i++
        }
        else if ((p >= 90 && p <= 97) || (p >= 100 && p <= 107)) {
            /*  bright color: ANSI color index 8-15  */
            setColor(p < 100 ? "fg" : "bg", { type: "index", index: p % 10 + 8 })
            i++
        }
        else if ((p === 38 || p === 48) && params[i + 1] === 5
            && i + 2 < params.length && params[i + 2] <= 255) {
            /*  256-color: ANSI color index 0-255  */
            setColor(p === 38 ? "fg" : "bg", { type: "index", index: params[i + 2] })
            i += 3
        }
        else if ((p === 38 || p === 48) && params[i + 1] === 2
            && i + 4 < params.length && params[i + 2] <= 255 && params[i + 3] <= 255 && params[i + 4] <= 255) {
            /*  RGB/truecolor (optionally reduced onto the nearest ANSI color)  */
            const rgb = (params[i + 2] << 16) | (params[i + 3] << 8) | params[i + 4]
            setColor(p === 38 ? "fg" : "bg", rc.lab !== null ?
                { type: "index", index: reduceColor(rc, rc.lab, rgb) } : { type: "rgb", rgb })
            i += 5
        }
        else {
            /*  non-color attribute or malformed extended color  */
            result.push(p)
            i++
        }
    }
    if (!changed)
        return result

    /*  apply the mapping rules (all matching ones in order, so the last match wins)  */
    let { fg, bg } = rc.src
    for (const rule of rc.mappings) {
        if (matchColor(rc, rule.fromFg, rc.src.fg) && matchColor(rc, rule.fromBg, rc.src.bg)) {
            if (rule.toFg.type !== "wildcard")
                fg = rule.toFg as InputColor
            if (rule.toBg.type !== "wildcard")
                bg = rule.toBg as InputColor
        }
    }

    /*  emit the target colors  */
    for (const [ kind, color ] of [ [ "fg", fg ], [ "bg", bg ] ] as const) {
        if (set[kind] || !sameColor(color, rc.dst[kind])) {
            result.push(...colorSGR(rc, color, kind))
            rc.dst[kind] = color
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
                    if (ch === 0x63) {
                        out.push(rc.defaults)
                        resetColors(rc)
                    }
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
                    if (ch === 0x70 && buf.subarray(seqStart + 2, i).toString("ascii") === "!") {
                        out.push(rc.defaults)
                        resetColors(rc)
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

/*  ==== debug mode ====  */

/*  the debug mode context  */
type Debug = {
    src:     Terminal                /*  emulated screen of the source output       */
    dst:     Terminal                /*  emulated screen of the target output       */
    pending: number                  /*  number of still unparsed screen writes     */
    prefix:  Buffer | null           /*  CTRL+a prefix key, if it was pressed       */
    active:  boolean                 /*  whether the debug overlay is displayed     */
    x:       number                  /*  column of the debug cursor                 */
    y:       number                  /*  row of the debug cursor                    */
    covered: Set<number>             /*  screen rows covered by the debug overlay   */
    full:    boolean                 /*  whether to restore all screen rows         */
    ansi:    string[]                /*  RGB colors of the ANSI colors 0-255        */
    hints:   Record<string, string>  /*  hints on the default colors                */
    mouse:   Map<number, boolean>    /*  mouse modes of the target screen           */
    mouseOn: boolean                 /*  whether the debug mouse mode is enabled    */
}

/*  the DECSET mouse tracking and encoding modes  */
const mouseModes = [ 9, 1000, 1002, 1003, 1005, 1006, 1015, 1016 ]

/*  determine a color of a screen cell, as its description and its SGR parameters  */
const cellColor = (cell: IBufferCell | undefined, kind: "fg" | "bg"): { name: string, sgr: number[] } => {
    const base = kind === "fg" ? 30 : 40
    if (cell === undefined || (kind === "fg" ? cell.isFgDefault() : cell.isBgDefault()))
        return { name: "default", sgr: [ base + 9 ] }
    const c = kind === "fg" ? cell.getFgColor() : cell.getBgColor()
    if (kind === "fg" ? cell.isFgPalette() : cell.isBgPalette())
        return { name: `ansi ${c}`, sgr: [ base + 8, 5, c ] }
    return { name: "#" + c.toString(16).padStart(6, "0"), sgr: [ base + 8, 2, (c >> 16) & 0xFF, (c >> 8) & 0xFF, c & 0xFF ] }
}

/*  determine the SGR sequence of the colors and attributes of a screen cell  */
const cellSGR = (cell: IBufferCell): string => {
    const params = [ 0 ]
    if (cell.isBold())          params.push(1)
    if (cell.isDim())           params.push(2)
    if (cell.isItalic())        params.push(3)
    if (cell.isUnderline())     params.push(4)
    if (cell.isBlink())         params.push(5)
    if (cell.isInverse())       params.push(7)
    if (cell.isInvisible())     params.push(8)
    if (cell.isStrikethrough()) params.push(9)
    if (cell.isOverline())      params.push(53)
    params.push(...cellColor(cell, "fg").sgr, ...cellColor(cell, "bg").sgr)
    return `\x1b[${params.join(";")}m`
}

/*  render the debug overlay: restore the previously covered screen rows from the target
    screen and draw the debug cursor and info box anew (with cursor, attributes, charset,
    and origin mode saved/restored by DECSC/DECRC around it), once all output is parsed  */
const debugRender = (dbg: Debug): void => {
    if (dbg.pending > 0)
        return
    const { cols, rows, modes } = dbg.dst
    const bufSrc = dbg.src.buffer.active
    const bufDst = dbg.dst.buffer.active
    let out = "\x1b[?2026h\x1b7\x1b(B\x1b[?6l" + (modes.insertMode ? "\x1b[4l" : "")

    /*  restore the previously covered screen rows (or all of them,
        as output in the meantime could have scrolled the debug overlay)  */
    const restore = dbg.full ? Array.from({ length: rows }, (_, y) => y) : [ ...dbg.covered ]
    for (const y of restore) {
        const line = bufDst.getLine(bufDst.baseY + y)
        if (line === undefined)
            continue
        let last = ""
        out += `\x1b[${y + 1};1H`
        for (let x = 0; x < cols; x++) {
            const cell = line.getCell(x)
            if (cell === undefined || cell.getWidth() === 0)
                continue
            const sgr = cellSGR(cell)
            if (sgr !== last)
                out += (last = sgr)
            out += cell.getChars() || " "
        }
    }
    dbg.covered.clear()
    dbg.full = false

    if (dbg.active) {
        /*  determine the observed cell (never the second half of a wide character)  */
        dbg.x = Math.max(Math.min(dbg.x, cols - 1), 0)
        dbg.y = Math.max(Math.min(dbg.y, rows - 1), 0)
        if (dbg.x > 0 && bufDst.getLine(bufDst.baseY + dbg.y)?.getCell(dbg.x)?.getWidth() === 0)
            dbg.x--
        const { x, y } = dbg
        const cellSrc = bufSrc.getLine(bufSrc.baseY + y)?.getCell(x)
        const cellDst = bufDst.getLine(bufDst.baseY + y)?.getCell(x)
        const w = Math.max(cellDst?.getWidth() ?? 1, 1)

        /*  draw the debug cursor as a 3x3 frame (with rounded corners) around the observed cell  */
        const border = "\x1b[0;38;2;204;51;51m"
        const plain  = "\x1b[0m"
        const frame  = [ "╭" + "─".repeat(w) + "╮", "│" + " ".repeat(w) + "│", "╰" + "─".repeat(w) + "╯" ]
        out += border
        for (let r = 0; r < 3; r++) {
            const fy = y - 1 + r
            if (fy < 0 || fy >= rows)
                continue
            for (let c = 0; c < w + 2; c++) {
                const fx = x - 1 + c
                if (fx < 0 || fx >= cols || (r === 1 && c > 0 && c <= w))
                    continue
                out += `\x1b[${fy + 1};${fx + 1}H` + frame[r][c]
            }
            dbg.covered.add(fy)
        }

        /*  determine the info box lines (as content and its display width)  */
        const W = 36
        const chars = cellDst?.getChars() ?? ""
        const pos   = `cell:      ${x + 1},${y + 1}`
        const lines: [ string, number ][] = []
        if (chars === "")
            lines.push([ `${pos} (empty)`, pos.length + 8 ])
        else {
            const cp = "U+" + (chars.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")
            lines.push([ `${pos} ${cp} "${chars}"`, pos.length + cp.length + w + 4 ])
        }
        for (const [ label, cell, side ] of [ [ "source", cellSrc, "src" ], [ "target", cellDst, "dst" ] ] as const) {
            for (const kind of [ "fg", "bg" ] as const) {
                const color  = cellColor(cell, kind)
                const index  = /^ansi (\d+)$/.exec(color.name)
                const hint   = color.name === "default" ? dbg.hints[side + kind] :
                    index !== null ? `= ${dbg.ansi[parseInt(index[1], 10)]}` : ""
                const name   = (hint !== "" ? `${color.name} ${hint}` : color.name).substring(0, W - 15)
                const swatch = `\x1b[0;${color.sgr.join(";")}m${kind === "fg" ? "███" : "   "}\x1b[0m`
                lines.push([ `${label} ${kind}: ${swatch} ${name}`, 15 + name.length ])
            }
        }

        /*  draw the info box in the top-right corner
            (or in the top-left corner, if the debug cursor is in the upper-right quadrant)  */
        const boxW = W + 4
        const boxH = lines.length + 2
        if (cols >= boxW && rows >= boxH) {
            const bx    = (y < rows / 2 && x >= cols / 2) ? 0 : cols - boxW
            const by    = 0
            const title = "ANSI Quantone Debug"
            const left  = Math.floor((boxW - 2 - (title.length + 2)) / 2)
            const right = boxW - 2 - (title.length + 2) - left
            out += `${border}\x1b[${by + 1};${bx + 1}H╭${"─".repeat(left)}\x1b[1;7m ${title} ${border}${"─".repeat(right)}╮`
            for (let i = 0; i < lines.length; i++)
                out += `\x1b[${by + i + 2};${bx + 1}H${border}│${plain} ${lines[i][0]}${" ".repeat(W - lines[i][1])} ${border}│`
            out += `\x1b[${by + boxH};${bx + 1}H╰${"─".repeat(boxW - 2)}╯`
            for (let r = by; r < by + boxH; r++)
                dbg.covered.add(r)
        }
    }

    /*  enable the mouse click reporting (in SGR encoding) while the debug overlay is displayed
        (again on each rendering, as the command could have changed it), and afterwards
        restore the mouse modes of the command (first all reset, then all set modes)  */
    if (dbg.active) {
        out += "\x1b[?1000h\x1b[?1006h"
        dbg.mouseOn = true
    }
    else if (dbg.mouseOn) {
        for (const state of [ false, true ])
            for (const mode of mouseModes)
                if ((dbg.mouse.get(mode) ?? false) === state)
                    out += `\x1b[?${mode}${state ? "h" : "l"}`
        dbg.mouseOn = false
    }
    out += "\x1b[0m" + (modes.insertMode ? "\x1b[4h" : "") + "\x1b8\x1b[?2026l"
    process.stdout.write(out)
}

/*  feed the source and target output into their emulated screens
    and re-render the debug overlay once both screens parsed all output  */
const debugFeed = (dbg: Debug, source: Buffer, target: Buffer): void => {
    if (dbg.covered.size > 0)
        dbg.full = true
    for (const [ screen, data ] of [ [ dbg.src, source ], [ dbg.dst, target ] ] as const) {
        if (data.length === 0)
            continue
        dbg.pending++
        screen.write(data, () => {
            if (--dbg.pending === 0 && (dbg.active || dbg.covered.size > 0))
                debugRender(dbg)
        })
    }
}

/*  decode the key at an input position, in its legacy encoding or in the xterm
    "modifyOtherKeys" or kitty keyboard protocol encoding (which applications like
    "lazygit" enable), into its name ("C-a", "a", "d", "A"-"D" for the cursor keys,
    "mod" for a sole modifier key, "click" for a left mouse button press at screen
    position x/y, "mouse" for any other mouse event, or "" for any other key),
    its length, and whether it is a key release event  */
const decodeKey = (data: Buffer, i: number): { key: string, len: number, release: boolean, x?: number, y?: number } => {
    if (data[i] !== 0x1B)
        return { key: data[i] === 0x01 ? "C-a" : data[i] === 0x61 ? "a" : data[i] === 0x64 ? "d" : "", len: 1, release: false }
    const s = data.subarray(i, i + 32).toString("latin1")
    const mouse = /^\x1b\[<(\d+);(\d+);(\d+)([Mm])/.exec(s)
    if (mouse !== null) {
        /*  SGR mouse event (left button press: button 0, with any modifiers, without motion)  */
        const click = (parseInt(mouse[1], 10) & ~(4 | 8 | 16)) === 0 && mouse[4] === "M"
        const x     = parseInt(mouse[2], 10) - 1
        const y     = parseInt(mouse[3], 10) - 1
        return { key: click ? "click" : "mouse", len: mouse[0].length, release: false, x, y }
    }
    const cursor = /^\x1b(?:\[(?:1;\d+(?::(\d+))?)?|O)([A-D])/.exec(s)
    if (cursor !== null)
        return { key: cursor[2], len: cursor[0].length, release: cursor[1] === "3" }
    const kitty = /^\x1b\[(\d+)(?::[\d:]*)?(?:;(\d+)(?::(\d+))?)?(?:;[\d:]*)?u/.exec(s)
    const xterm = /^\x1b\[27;(\d+);(\d+)~/.exec(s)
    const m     = kitty ?? xterm
    if (m !== null) {
        /*  key code and modifiers (ignoring the Caps Lock and Num Lock states)  */
        const code = parseInt(kitty !== null ? m[1] : m[2], 10)
        const mods = (parseInt((kitty !== null ? m[2] : m[1]) ?? "1", 10) - 1) & ~(64 | 128)
        let key = ""
        if      (code >= 57441 && code <= 57452) key = "mod"
        else if (code === 97  && mods === 4)     key = "C-a"
        else if (code === 97  && mods === 0)     key = "a"
        else if (code === 100 && mods === 0)     key = "d"
        return { key, len: m[0].length, release: kitty !== null && m[3] === "3" }
    }
    const other = /^\x1b(?:\[[\x30-\x3f]*[\x20-\x2f]*[\x40-\x7e]|O.)/.exec(s)
    return { key: "", len: other !== null ? other[0].length : 1, release: false }
}

/*  handle the user input in debug mode: "CTRL+a d" toggles the debug overlay, "CTRL+a a"
    and "CTRL+a CTRL+a" send a literal CTRL+a, and while the debug overlay is displayed,
    the cursor keys and left mouse clicks move the debug cursor and all other input is discarded  */
const debugInput = (dbg: Debug, data: Buffer, forward: (data: Buffer) => void): void => {
    let i = 0
    while (i < data.length) {
        if (dbg.prefix === null && !dbg.active && data[i] !== 0x01 && data[i] !== 0x1B) {
            /*  pass through all plain input up to the next potential prefix key  */
            let end = i
            while (end < data.length && data[end] !== 0x01 && data[end] !== 0x1B)
                end++
            forward(data.subarray(i, end))
            i = end
            continue
        }
        const { key, len, release, x, y } = decodeKey(data, i)
        const bytes = data.subarray(i, i + len)
        i += len
        if (release || key === "mod" || key === "mouse") {
            /*  key release, sole modifier key, or other mouse event: ignore it during the debug mode handling  */
            if (dbg.prefix === null && !dbg.active)
                forward(bytes)
        }
        else if (dbg.prefix !== null) {
            /*  key after the prefix key  */
            if (key === "d") {
                dbg.active = !dbg.active
                if (dbg.active) {
                    dbg.x = Math.floor(dbg.dst.cols / 2)
                    dbg.y = Math.floor(dbg.dst.rows / 2)
                }
                debugRender(dbg)
            }
            else if ((key === "C-a" || key === "a") && !dbg.active)
                forward(dbg.prefix)
            dbg.prefix = null
        }
        else if (key === "C-a") {
            /*  prefix key (kept in its original encoding)  */
            dbg.prefix = Buffer.from(bytes)
        }
        else if (dbg.active && key === "click" && x !== undefined && y !== undefined) {
            /*  left mouse click positions the debug cursor  */
            dbg.x = x
            dbg.y = y
            debugRender(dbg)
        }
        else if (dbg.active) {
            /*  cursor keys move the debug cursor  */
            const buffer = dbg.dst.buffer.active
            const width  = buffer.getLine(buffer.baseY + dbg.y)?.getCell(dbg.x)?.getWidth() ?? 1
            if      (key === "A") dbg.y = Math.max(dbg.y - 1, 0)
            else if (key === "B") dbg.y = Math.min(dbg.y + 1, dbg.dst.rows - 1)
            else if (key === "C") dbg.x = Math.min(dbg.x + Math.max(width, 1), dbg.dst.cols - 1)
            else if (key === "D") dbg.x = Math.max(dbg.x - 1, 0)
            if ([ "A", "B", "C", "D" ].includes(key))
                debugRender(dbg)
        }
        else
            forward(bytes)
    }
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
            "[-p|--profile <name>] " +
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
            "[-r|--reduce] " +
            "[-m|--map <fg>/<bg>:<fg>/<bg>[,...]] " +
            "[-d|--debug] " +
            "[--] " +
            "<command> [<args>...]"
        )
        .option("C", {
            alias:       "config",
            type:        "string",
            description: "path to config file"
        })
        .option("p", {
            alias:       "profile",
            type:        "string",
            default:     "default",
            description: "name of config profile section (merged after \"default\" and \"*\")"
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
        .option("r", {
            alias:       "reduce",
            type:        "boolean",
            description: "reduce RGB/truecolor input colors onto the nearest ANSI color 0-255"
        })
        .option("m", {
            alias:       "map",
            type:        "string",
            description: "color mapping(s) of input colors (repeatable or comma-separated)"
        })
        .option("d", {
            alias:       "debug",
            type:        "boolean",
            default:     false,
            description: "enable debug mode (with debug overlay toggled by \"CTRL+a d\")"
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
    let config: Config = { palette: {}, foreground: "auto", background: "none", reduce: false, mappings: [] }
    if (argv.C !== undefined || fs.existsSync(configPath)) {
        try {
            config = parseConfig(fs.readFileSync(configPath, "utf-8"), argv.p)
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
    if (argv.r !== undefined) config.reduce     = argv.r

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

    /*  parse the color mappings of the config file, followed by the ones of the
        command-line (a repeatable option, each with a comma-separated list)  */
    const mappings: ColorMapping[] = []
    for (const text of [ ...config.mappings, ...([] as string[]).concat(argv.m ?? []).flatMap((m) => m.split(",")) ]) {
        try {
            mappings.push(parseMapping(text))
        }
        catch (err: unknown) {
            fatalError(`invalid color mapping "${text}"`, err)
        }
    }

    /*  switch the terminal into raw mode  */
    if (process.stdin.isTTY) {
        ttyAttr.preserveAttr()
        ttyAttr.setRawMode()
    }

    /*  query the terminal for its ANSI colors and the default colors which are determined
        automatically (the default background always, to explicitly restore it on exit)  */
    const codes = [
        ...Array.from({ length: 256 }, (_, i) => `4;${i}`),
        ...(config.foreground === "auto" ? [ "10" ] : []),
        ...(config.background !== "none" ? [ "11" ] : [])
    ]
    const answer = process.stdin.isTTY ?
        await queryColors(codes) : { colors: new Map<string, string>(), rest: Buffer.alloc(0) }

    /*  determine the recoloring context (with the canonical xterm values as the fallbacks
        of the ANSI colors, and the ANSI colors 7/0 as the fallbacks of the default colors)  */
    const ansi = xtermColors.map((hex, i) => answer.colors.get(`4;${i}`) ?? hex)
    const resolveColor = (color: DefaultColor, code: string, fallback: number): QuantoneColor | null =>
        color === "none" ? null : color === "auto" ? (answer.colors.get(code) ?? ansi[fallback]) : color
    const fg    = resolveColor(config.foreground, "10", 7)
    const bg    = resolveColor(config.background, "11", 0)
    const fgSGR = fg !== null ? mapColor(options, fg, "fg") : null
    const bgOSC = bg !== null ?
        `\x1b]11;${quantone(options, bg).replace(/^#(..)(..)(..)$/, "rgb:$1/$2/$3")}\x1b\\` : null
    const rc: Recolor = {
        options,
        fgSGR,
        bgOSC,
        defaults: Buffer.from((bgOSC ?? "") + (fgSGR !== null ? `\x1b[${fgSGR.join(";")}m` : "")),
        ansi,
        lab:      config.reduce ? ansi.map((hex) => rgbToOKLab(parseInt(hex.substring(1), 16))) : null,
        reduced:  new Map<number, number>(),
        mappings,
        src:      { fg: { type: "default" }, bg: { type: "default" } },
        dst:      { fg: { type: "default" }, bg: { type: "default" } }
    }

    /*  establish the mapped default colors and reset them again on any exit
        (the background is explicitly restored, as not all terminals support OSC 111)  */
    const bgOrig = answer.colors.get("11")
    const bgReset = (bgOrig !== undefined ?
        `\x1b]11;${bgOrig.replace(/^#(..)(..)(..)$/, "rgb:$1/$2/$3")}\x1b\\` : "") + "\x1b]111\x1b\\"
    process.stdout.write(rc.defaults)
    process.once("exit", () => {
        fs.writeSync(1, (fgSGR !== null ? "\x1b[39m" : "") + (bgOSC !== null ? bgReset : ""))
    })

    /*  create the debug mode context with the emulated source and target screens
        (where the target screen starts with the mapped default colors, too, and
        where the terminal emulator is loaded in debug mode only)  */
    const xterm  = argv.d ? (await import("@xterm/headless")).default : null
    const screen = (xt: NonNullable<typeof xterm>) => new xt.Terminal({
        cols:             process.stdout.columns ?? 80,
        rows:             process.stdout.rows    ?? 24,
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
        mouseOn: false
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

        /*  disable the debug mouse mode on exit  */
        process.once("exit", () => {
            if (dbg.mouseOn)
                fs.writeSync(1, "\x1b[?1000l\x1b[?1006l")
        })
    }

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
        if (dbg !== null)
            debugFeed(dbg, chunk, transformed)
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
        if (dbg !== null)
            debugInput(dbg, data, (bytes) => { term.write(bytes) })
        else
            term.write(data)
    })
    process.stdin.resume()

    /*  handle terminal resize (of the emulated screens in debug mode, too)  */
    process.stdout.on("resize", () => {
        const cols = process.stdout.columns ?? 80
        const rows = process.stdout.rows    ?? 24
        term.resize(cols, rows)
        if (dbg !== null) {
            dbg.src.resize(cols, rows)
            dbg.dst.resize(cols, rows)
        }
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

