/*!
**  ansi-quantone -- Recolor ANSI Color Sequences of CLI Commands onto a Toned Palette
**  Copyright (c) 2026 Dr. Ralf S. Engelschall <rse@engelschall.com>
**  Licensed under MIT license
*/

import { quantone, type QuantoneOptions, type QuantoneColor } from "quantone"

import type { InputColor, ColorSpec, ColorMapping } from "./ansi-quantone-api-mapping.js"
import { classifyColor, rgbToOKLab, okLabToRGB }    from "./ansi-quantone-api-color.js"

/*  ==== ANSI SGR color transformation ====  */

/*  the recoloring context  */
export type Recolor = {
    options:  QuantoneOptions                      /*  palette options                                */
    contrast: number                               /*  minimum OKLab lightness contrast (0: none)     */
    fgSGR:    number[] | null                      /*  SGR parameters of mapped default foreground    */
    bgOSC:    string   | null                      /*  OSC 11 sequence of mapped default background   */
    defaults: Buffer                               /*  SGR/OSC sequences of both mapped defaults      */
    fgSrc:    string   | null                      /*  input color of mapped default foreground       */
    bgSrc:    string   | null                      /*  input color of mapped default background       */
    fgOut:    string                               /*  displayed color of default foreground          */
    bgOut:    string                               /*  displayed color of default background          */
    ansi:     string[]                             /*  RGB colors of the ANSI colors 0-255            */
    lab:      [ number, number, number ][] | null  /*  OKLab colors of the ANSI colors (if reducing)  */
    reduced:  Map<number, number>                  /*  cache of RGB colors reduced onto ANSI colors   */
    guarded:  Map<string, string>                  /*  cache of contrast-guarded text colors          */
    mappings: ColorMapping[]                       /*  color mapping rules                            */
    src:      { fg: InputColor, bg: InputColor }   /*  current source colors (after reduction)        */
    dst:      { fg: string, bg: string }           /*  current emitted target color SGR parameters    */
    inverse:  boolean                              /*  current reverse video (SGR 7) state            */
    buf:      Buffer                               /*  buffered incomplete escape sequence            */
}

/*  convert an RGB color "#rrggbb" into its truecolor SGR parameters  */
export const hexSGR = (hex: string, kind: "fg" | "bg"): number[] => {
    const n = parseInt(hex.substring(1), 16)
    return [ kind === "fg" ? 38 : 48, 2, (n >> 16) & 0xFF, (n >> 8) & 0xFF, n & 0xFF ]
}

/*  map a color onto the palette and return its truecolor SGR parameters  */
export const mapColor = (options: QuantoneOptions, color: QuantoneColor, kind: "fg" | "bg"): number[] =>
    hexSGR(quantone(options, color), kind)

/*  determine the OKLab lightness of an RGB color "#rrggbb"  */
const lightness = (hex: string): number =>
    rgbToOKLab(parseInt(hex.substring(1), 16))[0]

/*  guard the lightness contrast of a mapped text color "out" (mapped from the input color "src")
    against the displayed back color "back": if too low, re-map the input color with its lightness
    stepped away from the back color, first keeping and then flipping its polarity, until
    the contrast is reached (or else take the one with the highest contrast)  */
export const guardContrast = (rc: Recolor, src: string, out: string, back: string): string => {
    const Lb = lightness(back)
    const Lo = lightness(out)
    if (Math.abs(Lo - Lb) >= rc.contrast)
        return out
    const key = src + back
    let result = rc.guarded.get(key)
    if (result === undefined) {
        const [ L, A, B ] = rgbToOKLab(parseInt(src.substring(1), 16))
        const dir = Lo > Lb || (Lo === Lb && Lb < 0.5) ? 1 : -1
        let best = Math.abs(Lo - Lb)
        result = out
        search: for (const d of [ dir, -dir ]) {
            for (let k = 1; k <= 64; k++) {
                const l   = Math.max(0, Math.min(1, L + d * k / 64))
                const hex = quantone(rc.options, "#" + okLabToRGB(l, A, B).toString(16).padStart(6, "0"))
                const dL  = Math.abs(lightness(hex) - Lb)
                if (dL > best) {
                    best   = dL
                    result = hex
                    if (dL >= rc.contrast)
                        break search
                }
                if (l === 0 || l === 1)
                    break
            }
        }
        if (rc.guarded.size >= 4096)
            rc.guarded.clear()
        rc.guarded.set(key, result)
    }
    return result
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

/*  determine the RGB color "#rrggbb" of an explicit input color  */
const explicitHex = (rc: Recolor, color: Exclude<InputColor, { type: "default" }>): string =>
    color.type === "index" ? rc.ansi[color.index] : "#" + color.rgb.toString(16).padStart(6, "0")

/*  determine the RGB input color of an input color (null for a not mapped default color)  */
const sourceHex = (rc: Recolor, color: InputColor, kind: "fg" | "bg"): string | null =>
    color.type === "default" ? (kind === "fg" ? rc.fgSrc : rc.bgSrc) : explicitHex(rc, color)

/*  determine the RGB output color of an input color, as displayed  */
const outputHex = (rc: Recolor, color: InputColor, kind: "fg" | "bg"): string =>
    color.type === "default" ? (kind === "fg" ? rc.fgOut : rc.bgOut) : quantone(rc.options, explicitHex(rc, color))

/*  map an input color onto the palette and return its SGR parameters
    (where the default foreground gets the mapped default foreground, if any)  */
const colorSGR = (rc: Recolor, color: InputColor, kind: "fg" | "bg"): number[] => {
    if (color.type === "default")
        return kind === "fg" ? (rc.fgSGR ?? [ 39 ]) : [ 49 ]
    return mapColor(rc.options, explicitHex(rc, color), kind)
}

/*  reset the current source and target colors to the terminal default colors  */
export const resetColors = (rc: Recolor): void => {
    rc.src     = { fg: { type: "default" }, bg: { type: "default" } }
    rc.dst     = { fg: (rc.fgSGR ?? [ 39 ]).join(";"), bg: "49" }
    rc.inverse = false
}

/*  transform an SGR parameter sequence, rewriting all colors onto the palette:
    track the current source colors (with RGB colors optionally reduced onto ANSI colors),
    apply the mapping rules (last match wins), and emit the target colors after all
    non-color attributes (which are passed through unchanged) -- the colors set by
    the sequence always, the other ones only if their mapping changed  */
export const transformSGR = (params: number[], rc: Recolor): number[] => {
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
        else if (p === 7 || p === 27) {
            /*  reverse video: track it (as it swaps the displayed text and back colors)  */
            result.push(p)
            rc.inverse = p === 7
            changed    = true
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

    /*  determine the target colors, with the contrast of the displayed text color
        (the background color under reverse video) guarded against the displayed back color,
        where a default background as text color is kept if it remains unchanged  */
    const target = { fg: colorSGR(rc, fg, "fg"), bg: colorSGR(rc, bg, "bg") }
    if (rc.contrast > 0) {
        const [ tk, bk ]     = rc.inverse ? [ "bg", "fg" ] as const : [ "fg", "bg" ] as const
        const [ text, back ] = rc.inverse ? [ bg, fg ] : [ fg, bg ]
        const src = sourceHex(rc, text, tk)
        if (src !== null) {
            const hex = guardContrast(rc, src, outputHex(rc, text, tk), outputHex(rc, back, bk))
            if (!(text.type === "default" && tk === "bg" && hex === rc.bgOut))
                target[tk] = hexSGR(hex, tk)
        }
    }

    /*  emit the target colors (the ones set by the sequence always, the others if changed)  */
    for (const kind of [ "fg", "bg" ] as const) {
        const sgr = target[kind].join(";")
        if (set[kind] || sgr !== rc.dst[kind]) {
            result.push(...target[kind])
            rc.dst[kind] = sgr
        }
    }
    return result
}

/*  determine whether a string command sets (OSC 11) or resets (OSC 111) the default background  */
export const isBgChange = (seq: Buffer): boolean =>
    /^\x1b\](?:11;(?!\?)|111(?:;|\x07|\x1b))/.test(seq.toString("latin1"))

