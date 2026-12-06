
ChangeLog
=========

0.9.2 (2026-12-06)
------------------

-   FEATURE [code, docs]: contrast guard (`-k`/`--contrast`) re-maps text colors onto a lighter or
    darker palette shade if their OKLab lightness contrast to the displayed background is too low
-   FEATURE [code, docs]: lightness gamma (`-g`/`--gamma`) of the input colors
-   REFACTOR [code, docs]: delegate contrast guard and gamma to Quantone 0.9.7 (as palette options)

0.9.1 (2026-12-06)
------------------

-   BUGFIX [code, docs]: cache queried terminal colors per tmux client and use them in tmux popups,
    which answer no color queries (falling back to too light xterm colors before)

0.9.0 (2026-12-06)
------------------

-   FEATURE [code, docs, infr]: command `ansi-quantone` recolors a PTY-run command onto a Quantone palette
-   FEATURE [code, docs, infr]: recolor terminal default colors (`-F`/`-B`), add palette `-l`/`-u` options
-   FEATURE [code, infr]: debug mode (`-d`) with `CTRL+a d` overlay comparing source and target cell colors
-   FEATURE [code, docs, infr]: profile-based YAML configuration with sections selected via `-p`
-   FEATURE [code, docs, infr]: reduction (`-r`) of RGB/truecolor input colors onto nearest ANSI colors
-   FEATURE [code, docs, infr]: color mapping rules (`-m`) `<fg>/<bg> : <fg>/<bg>` applied before recoloring
-   FEATURE [code, docs, infr]: programmatic API `run()` with pluggable `TerminalIO`, CLI as thin wrapper
-   REFACTOR [code]: split API module `ansi-quantone-api.ts` into cohesive `ansi-quantone-api-*.ts` modules

