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

/*  convert an OKLab color into an RGB color, reducing its chroma (by bisection) just
    enough to re-enter the sRGB gamut, which leaves its lightness and hue untouched  */
export const okLabToRGB = (L: number, a: number, b: number): number => {
    const linear = (f: number): number[] => {
        const l = (L + 0.3963377774 * a * f + 0.2158037573 * b * f) ** 3
        const m = (L - 0.1055613458 * a * f - 0.0638541728 * b * f) ** 3
        const s = (L - 0.0894841775 * a * f - 1.2914855480 * b * f) ** 3
        return [
            +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
            -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
            -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s
        ]
    }
    const inGamut = (c: number[]): boolean => c.every((v) => v >= -1e-6 && v <= 1 + 1e-6)
    let rgb = linear(1)
    if (!inGamut(rgb)) {
        let lo = 0
        let hi = 1
        for (let i = 0; i < 16; i++) {
            const mid = (lo + hi) / 2
            if (inGamut(linear(mid)))
                lo = mid
            else
                hi = mid
        }
        rgb = linear(lo)
    }
    const [ r, g, bl ] = rgb.map((v) => {
        const c = Math.max(0, Math.min(1, v))
        return Math.round((c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055) * 255)
    })
    return (r << 16) | (g << 8) | bl
}

