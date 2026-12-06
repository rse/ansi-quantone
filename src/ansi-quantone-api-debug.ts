/*!
**  ansi-quantone -- Recolor ANSI Color Sequences of CLI Commands onto a Toned Palette
**  Copyright (c) 2026 Dr. Ralf S. Engelschall <rse@engelschall.com>
**  Licensed under MIT license
*/

import type { Terminal, IBufferCell } from "@xterm/headless"

import type { TerminalIO } from "./ansi-quantone-api-types.js"

/*  ==== debug mode ====  */

/*  the debug mode context  */
export type Debug = {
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
    output:  TerminalIO              /*  terminal to render the debug overlay onto  */
}

/*  the DECSET mouse tracking and encoding modes  */
export const mouseModes = [ 9, 1000, 1002, 1003, 1005, 1006, 1015, 1016 ]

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
    dbg.output.write(out)
}

/*  feed the source and target output into their emulated screens
    and re-render the debug overlay once both screens parsed all output  */
export const debugFeed = (dbg: Debug, source: Buffer, target: Buffer): void => {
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
export const debugInput = (dbg: Debug, data: Buffer, forward: (data: Buffer) => void): void => {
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

