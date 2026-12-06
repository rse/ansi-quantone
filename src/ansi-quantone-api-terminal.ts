/*!
**  ansi-quantone -- Recolor ANSI Color Sequences of CLI Commands onto a Toned Palette
**  Copyright (c) 2026 Dr. Ralf S. Engelschall <rse@engelschall.com>
**  Licensed under MIT license
*/

import process     from "node:process"
import crypto      from "node:crypto"
import fs          from "node:fs"
import os          from "node:os"
import path        from "node:path"
import { spawnSync } from "node:child_process"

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

/*  load the cached terminal colors (or none on a missing or broken cache file)  */
export const loadColors = (file: string): Map<string, string> => {
    try {
        const data: unknown = JSON.parse(fs.readFileSync(file, "utf8"))
        if (typeof data !== "object" || data === null || Array.isArray(data))
            return new Map()
        return new Map(Object.entries(data).filter((entry): entry is [ string, string ] =>
            typeof entry[1] === "string" && /^#[0-9a-f]{6}$/.test(entry[1])))
    }
    catch (_err: unknown) {
        return new Map()
    }
}

/*  save the queried terminal colors over the cached ones (ignoring any failures),
    atomically via a temporary file, so concurrent runs never read a partial file  */
export const saveColors = (file: string, colors: Map<string, string>): void => {
    const temp = `${file}.${process.pid}.tmp`
    try {
        const merged = new Map([ ...loadColors(file), ...colors ])
        fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
        fs.writeFileSync(temp, JSON.stringify(Object.fromEntries(merged)) + "\n", { mode: 0o600 })
        fs.renameSync(temp, file)
    }
    catch (_err: unknown) {
        try { fs.unlinkSync(temp) }
        catch (_err2: unknown) { /*  ignore  */ }
    }
}

/*  ==== process stdio terminal ====  */

/*  determine the cache file of the queried colors of the process stdio terminal: only within
    tmux, where e.g. popups do not answer color queries, and per tmux client (as identified by
    the server socket and the client PID), as each client can be a different terminal  */
const cacheFile = (): string | undefined => {
    const tmux = process.env.TMUX ?? ""
    if (tmux === "")
        return undefined
    const result = spawnSync("tmux", [ "display-message", "-p", "#{client_pid}" ],
        { encoding: "utf8", stdio: [ "ignore", "pipe", "ignore" ], timeout: 2000 })
    const client = result.status === 0 ? result.stdout.trim() : ""
    if (!/^\d+$/.test(client))
        return undefined
    const socket = tmux.replace(/,\d+,\d+$/, "")
    const dir = path.join(process.env.XDG_CACHE_HOME ?? path.join(os.homedir(), ".cache"), "ansi-quantone")
    const key = crypto.createHash("sha1").update(`${socket}:${client}`).digest("hex").substring(0, 16)
    return path.join(dir, `colors-tmux-${key}.json`)
}

/*  the terminal I/O of the process stdio (the default terminal of a recoloring run)  */
export const stdioTerminal = (): TerminalIO => ({
    query:    process.stdin.isTTY === true,
    cache:    cacheFile(),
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

