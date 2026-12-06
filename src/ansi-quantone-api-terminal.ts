/*!
**  ansi-quantone -- Recolor ANSI Color Sequences of CLI Commands onto a Toned Palette
**  Copyright (c) 2026 Dr. Ralf S. Engelschall <rse@engelschall.com>
**  Licensed under MIT license
*/

import process     from "node:process"

import ttyAttr     from "tty-attr"

import type { TerminalIO } from "./ansi-quantone-api-types.js"

/*  ==== terminal color query ====  */

/*  the canonical xterm RGB values of the ANSI colors 0-255
    (the fallbacks for the colors not reported by the terminal)  */
export const xtermColors = Array.from({ length: 256 }, (_, i): string => {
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
export const queryColors = (terminal: TerminalIO, codes: string[]): Promise<{ colors: Map<string, string>, rest: Buffer }> => {
    return new Promise((resolve) => {
        let data = ""
        const finish = () => {
            clearTimeout(timer)
            offData()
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
        const timer   = setTimeout(finish, 1000)
        const offData = terminal.onData(onData)
        terminal.write(codes.map((code) => `\x1b]${code};?\x1b\\`).join("") + "\x1b[c")
    })
}

/*  ==== process stdio terminal ====  */

/*  the terminal I/O of the process stdio (the default terminal of a recoloring run)  */
export const stdioTerminal = (): TerminalIO => ({
    query:    process.stdin.isTTY === true,
    columns:  () => process.stdout.columns ?? 80,
    rows:     () => process.stdout.rows    ?? 24,
    write:    (data, cb) => process.stdout.write(data, cb),
    onDrain:  (cb) => { process.stdout.once("drain", cb) },
    onData:   (cb) => {
        process.stdin.on("data", cb)
        process.stdin.resume()
        return () => {
            process.stdin.off("data", cb)
            process.stdin.pause()
        }
    },
    onResize: (cb) => {
        process.stdout.on("resize", cb)
        return () => { process.stdout.off("resize", cb) }
    },
    onSignal: (cb) => {
        const handlers = ([ "SIGTERM", "SIGHUP" ] as const).map((signal) => [ signal, () => { cb(signal) } ] as const)
        for (const [ signal, handler ] of handlers)
            process.on(signal, handler)
        return () => {
            for (const [ signal, handler ] of handlers)
                process.off(signal, handler)
        }
    },
    setup:    () => {
        if (process.stdin.isTTY) {
            ttyAttr.preserveAttr()
            ttyAttr.setRawMode()
        }
    },
    restore:  () => {
        if (process.stdin.isTTY)
            ttyAttr.restoreAttr()
    }
})

