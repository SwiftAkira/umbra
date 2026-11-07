# DMG window

`background.tiff` is the macOS installer window (660×400 pt, with a 2× layer for Retina).
It's rendered from `background.html`: open it in a browser at 660×400, screenshot it at 1× and 2×,
then combine both into one TIFF, e.g. `tiffutil -cathidpicheck bg.png bg@2x.png -out background.tiff`.

The icon positions in `../tauri.macos.conf.json` (app at 180,170 and Applications at 480,170)
match the artwork; the grey plates under them keep Finder's labels readable in light and dark mode.
