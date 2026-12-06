/*!
**  ansi-quantone -- Recolor ANSI Color Sequences of CLI Commands onto a Toned Palette
**  Copyright (c) 2026 Dr. Ralf S. Engelschall <rse@engelschall.com>
**  Licensed under MIT license
*/

import type { QuantoneColor } from "quantone"

/*  ==== color mapping rules ====  */

/*  an input color: the terminal default color, an ANSI color index 0-255, or an RGB/truecolor value  */
export type InputColor =
    | { type: "default" }
    | { type: "index", index: number }
    | { type: "rgb",   rgb:   number }

/*  a color of a mapping rule (ranges and classes on the source side only)  */
export type ColorSpec =
    | InputColor
    | { type: "wildcard" }
    | { type: "range", from: number, to: number }
    | { type: "class", family: string | null, tone: string | null }

/*  a color mapping rule "<fg>/<bg> : <fg>/<bg>"  */
export type ColorMapping = { fromFg: ColorSpec, fromBg: ColorSpec, toFg: ColorSpec, toBg: ColorSpec }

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

/*  resolve a color onto its RGB color "#rrggbb" (with the ANSI colors as given)  */
export const colorToHex = (color: QuantoneColor, ansi: string[]): string => {
    const spec = parseColorSpec(String(color), true)
    if (spec.type === "index")
        return ansi[spec.index]
    else if (spec.type === "rgb")
        return "#" + spec.rgb.toString(16).padStart(6, "0")
    throw new Error(`invalid color "${color}"`)
}

/*  parse a color mapping rule "<fg>/<bg> : <fg>/<bg>"  */
export const parseMapping = (text: string): ColorMapping => {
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

