/*!
**  ansi-quantone -- Recolor ANSI Color Sequences of CLI Commands onto a Toned Palette
**  Copyright (c) 2026 Dr. Ralf S. Engelschall <rse@engelschall.com>
**  Licensed under MIT license
*/

import { type Recolor, transformSGR, resetColors, isBgChange } from "./ansi-quantone-api-sgr.js"

/*  ==== stream processing with partial sequence buffering ====  */

/*  parser states for the escape sequence state machine  */
const S_NORMAL     = 0  /*  plain text, scanning for ESC           */
const S_ESC        = 1  /*  just saw ESC, determining sequence type */
const S_ESC_INTER  = 2  /*  ESC + intermediate bytes (nF sequence) */
const S_CSI_PARAM  = 3  /*  CSI parameter bytes                    */
const S_CSI_INTER  = 4  /*  CSI intermediate bytes                 */
const S_STR_BODY   = 5  /*  string command body (OSC/DCS/APC/PM/SOS) */
const S_STR_ESC    = 6  /*  ESC inside string command (potential ST)  */

/*  the UTF-8 bytes of U+10EEEE, the placeholder character of the Kitty Graphics Protocol,
    whose foreground (and underline) color encodes the image (and placement) id  */
const PLACEHOLDER = Buffer.from("\u{10EEEE}", "utf8")

/*  process a raw byte chunk through the escape sequence state machine
    (operates on raw bytes so UTF-8 multi-byte sequences are never decoded/buffered;
    ESC and all escape sequence bytes are in the ASCII range 0x00-0x7F which never
    overlaps with UTF-8 continuation bytes 0x80-0xBF, so raw scanning is safe)  */
export const processChunk = (chunk: Buffer, rc: Recolor): Buffer => {
    const buf = rc.buf.length === 0 ? chunk : Buffer.concat([ rc.buf, chunk ])
    const out: Buffer[] = []
    let i = 0
    let seqStart = -1
    let state = S_NORMAL

    /*  the last emitted mapped SGR sequence: its output index and its original bytes  */
    let sgr: { index: number, raw: Buffer } | null = null

    /*  emit text, where text starting with a Kitty Graphics placeholder directly after a
        mapped SGR sequence gets the original colors of it instead (as they encode the
        image id), and the next SGR sequence re-emits the mapped colors  */
    const text = (data: Buffer) => {
        if (sgr !== null && sgr.index === out.length - 1
            && data.subarray(0, PLACEHOLDER.length).equals(PLACEHOLDER)) {
            out[sgr.index] = sgr.raw
            rc.dst = { fg: "", bg: "" }
        }
        out.push(data)
    }

    while (i < buf.length) {
        const ch = buf[i]
        switch (state) {
            case S_NORMAL: {
                /*  fast-scan for next ESC byte  */
                const escIdx = buf.indexOf(0x1B, i)
                if (escIdx === -1) {
                    text(buf.subarray(i))
                    i = buf.length
                }
                else {
                    if (escIdx > i)
                        text(buf.subarray(i, escIdx))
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
                            /*  hold back an SGR sequence ending the chunk until the text
                                after it tells whether it colors a Kitty Graphics placeholder  */
                            if (i + 1 === buf.length) {
                                i = buf.length
                                break
                            }
                            const params = paramStr === "" ? [ 0 ] : paramStr.split(";").map(Number)
                            const mapped = transformSGR(params, rc)
                            sgr = { index: out.length, raw: buf.subarray(seqStart, i + 1) }
                            out.push(Buffer.from(`\x1b[${mapped.join(";")}m`))
                        }
                        else
                            out.push(buf.subarray(seqStart, i + 1))
                    }
                    else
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
        rc.buf = Buffer.from(buf.subarray(seqStart))
    else
        rc.buf = Buffer.alloc(0)
    return Buffer.concat(out)
}

