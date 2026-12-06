/*!
**  ansi-quantone -- Recolor ANSI Color Sequences of CLI Commands onto a Toned Palette
**  Copyright (c) 2026 Dr. Ralf S. Engelschall <rse@engelschall.com>
**  Licensed under MIT license
*/

/*  ==== color classification and conversion ====  */

/*  classify an RGB color into its hue family and lightness tone (as in "ansi-recolor"):
    colors with a chroma below 48 are "grey", the others "warm" (hue 280°-60°: magenta, red,
    orange, yellow) or "cool" (hue 60°-280°: green, cyan, blue, violet), and their luma
    (Rec. 709) yields the tone "dark" (below 64), "light" (above 180), or "mid"  */
export const classifyColor = (rgb: number): { family: string, tone: string } => {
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
export const rgbToOKLab = (rgb: number): [ number, number, number ] => {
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

