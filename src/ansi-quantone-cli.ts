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
import YAML        from "yaml"
import { run, type Config, type QuantoneOptions, type QuantoneColor } from "./ansi-quantone-api.js"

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
    shift:     false,
    gamma:     false,
    contrast:  false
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
    const result: Config = { palette: {}, foreground: "auto", background: "none", reduce: false, mappings: [], debug: false }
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
            "[-g|--gamma <factor>] " +
            "[-k|--contrast <percent>] " +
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
        .option("g", {
            alias:       "gamma",
            type:        "number",
            description: "OKLCH lightness gamma of the input colors (> 1 lightens, < 1 darkens)"
        })
        .option("k", {
            alias:       "contrast",
            type:        "number",
            description: "minimum OKLCH lightness contrast of text colors in percent (0: none)"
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
    let config: Config = { palette: {}, foreground: "auto", background: "none", reduce: false, mappings: [], debug: false }
    if (argv.C !== undefined || fs.existsSync(configPath)) {
        try {
            config = parseConfig(fs.readFileSync(configPath, "utf-8"), argv.p)
        }
        catch (err: unknown) {
            fatalError(`failed to read and parse config file "${configPath}"`, err)
        }
    }
    const options = config.palette

    /*  let the command-line options override the config file options
        (where the color mappings of the command-line, a repeatable option
        with a comma-separated list each, are appended to the ones of the config file)  */
    if (argv.n !== undefined) options.neutral   = argv.n
    if (argv.a !== undefined) options.accent    = argv.a
    if (argv.s !== undefined) options.shades    = argv.s
    if (argv.c !== undefined) options.chromatic = argv.c
    if (argv.l !== undefined) options.floor     = argv.l
    if (argv.u !== undefined) options.ceiling   = argv.u
    if (argv.t !== undefined) options.threshold = argv.t
    if (argv.S !== undefined) options.shift     = argv.S
    if (argv.g !== undefined) options.gamma     = argv.g
    if (argv.k !== undefined) options.contrast  = argv.k
    if (argv.F !== undefined) config.foreground = argv.F
    if (argv.B !== undefined) config.background = argv.B
    if (argv.r !== undefined) config.reduce     = argv.r
    config.debug = argv.d
    config.mappings.push(...([] as string[]).concat(argv.m ?? []).flatMap((m) => m.split(",")))

    /*  run the application with recoloring on the process stdio  */
    const exitCode = await run(config, app, restArgs)
    process.exit(exitCode)
}
main().catch((err: unknown) => {
    fatalError(err instanceof Error ? err.message : String(err))
})

