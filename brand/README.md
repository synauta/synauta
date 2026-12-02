# Synauta visual identity

Version 1 formalizes the existing four-part Synauta symbol. It keeps the original geometry and the established forest, mint and paper palette. The product name is **Synauta**; do not add "Rooms" to the wordmark.

![Synauta identity overview](preview.png)

## Assets

The SVG files are editable vector masters. All wordmarks are outlined paths: no installed font, remote font request or embedded script is needed. The PNG files have transparent backgrounds except the tile and favicon variants.

| Asset | Use |
| --- | --- |
| `svg/synauta-mark-light.svg` / `dark.svg` | Standalone symbol on light / dark surfaces |
| `svg/synauta-lockup-light.svg` / `dark.svg` | Primary horizontal symbol and wordmark |
| `svg/synauta-stacked-light.svg` / `dark.svg` | Centered vertical compositions |
| `svg/synauta-wordmark-light.svg` / `dark.svg` | Wordmark without the symbol |
| `svg/synauta-mark-black.svg` / `white.svg` | Single-color symbol |
| `svg/synauta-lockup-black.svg` / `white.svg` | Single-color horizontal logo |
| `svg/synauta-tile.svg` | Square app/avatar tile |
| `svg/synauta-favicon.svg` | Rounded browser icon |
| `svg/synauta-favicon-16.svg` | Optically adjusted 16-pixel browser icon |
| `favicon.ico` | Explicit 16, 32 and 48-pixel browser frames |
| `png/` | Raster equivalents; horizontal logos at 1024 px wide, symbols at 512 px |

`light` names the intended background, not the color of the mark. Use the dark variant on forest or ink surfaces. Avoid putting the white variant directly on a light background.

## Geometry and spacing

The symbol uses the existing 32-unit square: the visible mark spans x=5..27 and y=7..25. Primary blocks are 10 by 10 units; secondary blocks are 10 by 6 units; internal gaps are 2 units. Preserve the diagonal arrangement and square corners.

Leave at least 4 symbol units of clear space around visible artwork. Use the full mark at 24 px or larger and the horizontal lockup at 120 px or larger. Browser favicons are the small-size exception: the 16-pixel source snaps the blocks and gaps to the pixel grid. The app tile has its own built-in padding.

Scale proportionally. Do not rotate the mark, close its gaps, independently recolor blocks, add gradients/shadows, or attach a feature name to the logo. Keep the wordmark's capitalization and spacing. Prefer the standalone mark when the available space makes the wordmark too small.

## Color and typography

| Name | Hex | Role |
| --- | --- | --- |
| Forest | `#1B514A` | Primary symbol and icon background |
| Mint | `#91C2B8` | Secondary blocks |
| Paper | `#F6FBFA` | Reversed primary blocks and wordmark |
| Ink | `#142530` | Wordmark on light surfaces |

The horizontal wordmark uses Inter Bold, optical size 32, with tracking of -0.04 em. Inter is by Rasmus Andersson and the Inter Project Authors; see [the official font](https://rsms.me/inter/) and the included [SIL Open Font License](Inter-LICENSE.txt). The exported outlines use official Inter Variable version `4.001;git-9221beed3`, downloaded from `https://rsms.me/inter/font-files/InterVariable.woff2`, SHA-256 `693b77d4f32ee9b8bfc995589b5fad5e99adf2832738661f5402f9978429a8e3`. No font binary is bundled.

The existing in-product symbol may inherit the UI's accessible foreground color. Its geometry stays the same. Exported brand artwork uses the palette above.

## Web integration

The web app declares `/favicon.svg` and a multi-frame `/favicon.ico`; both are explicitly served by the production server without authentication. The existing Apple touch icon and 192/512-pixel icons are exported from the same square tile. This does not introduce an app manifest, installation flow or service worker.

SVG masters have no external references. PNG exports were rendered with resvg 2.6.2; font outlines were shaped with HarfBuzz and FontTools, and the ICO frames were packed with Pillow. Raster exports are convenience copies; retain the SVG masters when editing the identity.
