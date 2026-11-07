# Icon sources

Every app icon is drawn from one geometry: the eclipse in `public/icon.svg` (a lit disc with a
shadow disc over it). `geo.py` turns that into a single crescent path, and `svgs.py` writes the SVGs
here plus the Android vector drawables. Rasterise the SVGs with any renderer (a headless browser
works well) to rebuild the PNGs.

| Platform | Files | What they give you |
| --- | --- | --- |
| Android 8+ | `android/mipmap-anydpi-v26`, `android/drawable` | Adaptive icon; the monochrome layer enables Android 13+ themed icons |
| Android 7 | `android/mipmap-*` PNGs | Legacy square and round icons |
| iOS 18+ | `ios/AppIcon.appiconset` | Light, dark and tinted app icons |
| macOS 26+ | `Umbra.icon` (Icon Composer) | Liquid Glass icon with automatic dark, clear and tinted looks |
| older macOS | `icon.icns` | Classic icon on the macOS grid |

The generated Android and iOS projects get these via `scripts/apply-mobile-icons.mjs`.
