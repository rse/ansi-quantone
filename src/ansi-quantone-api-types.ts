/*!
**  ansi-quantone -- Recolor ANSI Color Sequences of CLI Commands onto a Toned Palette
**  Copyright (c) 2026 Dr. Ralf S. Engelschall <rse@engelschall.com>
**  Licensed under MIT license
*/

import type { QuantoneOptions, QuantoneColor } from "quantone"

/*  ==== API types ====  */

/*  the input color of a terminal default color: a color, "auto" (query terminal), or "none"  */
export type DefaultColor = QuantoneColor | "auto" | "none"

/*  the entire configuration  */
export type Config = {
    palette:    QuantoneOptions  /*  palette options of Quantone                         */
    foreground: DefaultColor     /*  input color of the terminal default foreground      */
    background: DefaultColor     /*  input color of the terminal default background      */
    contrast:   number           /*  minimum text lightness contrast in percent (or 0)   */
    reduce:     boolean          /*  reduce RGB/truecolor input colors onto ANSI colors  */
    mappings:   string[]         /*  color mapping rules "<fg>/<bg> : <fg>/<bg>"         */
    debug:      boolean          /*  enable debug mode                                   */
}

/*  the terminal I/O of a recoloring run (e.g. the process stdio,
    or a bridge to the terminal of a Web UI), where all "on*" functions
    register a callback and return a function to unregister it again  */
export type TerminalIO = {
    query:    boolean                                                /*  whether it answers queries   */
    cache?:   string                                                 /*  cache file of queried colors */
    columns:  () => number                                           /*  current number of columns    */
    rows:     () => number                                           /*  current number of rows       */
    write:    (data: Buffer | string, cb?: () => void) => boolean    /*  write output (false: full)   */
    onDrain:  (cb: () => void) => void                               /*  once output drained again    */
    onData:   (cb: (data: Buffer) => void) => () => void             /*  on input data                */
    onResize: (cb: () => void) => () => void                         /*  on terminal size changes     */
    onSignal: (cb: (signal: "SIGTERM" | "SIGHUP") => void) => () => void  /*  on termination   */
    setup:    () => void                                             /*  switch into raw mode         */
    restore:  () => void                                             /*  restore original mode        */
}

