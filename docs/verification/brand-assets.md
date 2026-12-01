# Brand assets and favicon

This change formalizes the existing four-block symbol, supplies outlined horizontal/stacked/wordmark and single-color SVGs plus transparent PNGs, and adds browser favicon declarations and explicit production static routes. The app's existing inline symbol and layout are unchanged. Agent onboarding is a separate design discussion and is not implemented here.

The SVG and PNG identity board was visually inspected on light and dark surfaces. The ICO contains independently rendered 16, 32 and 48-pixel frames, verified byte-for-byte against their source PNGs. Transparent mark and lockup exports were checked for alpha transparency. The 16-pixel mark uses an optical grid adjustment; larger sizes preserve the existing geometry.

The font source and license are recorded in the [brand guide](../../brand/README.md). Wordmarks are paths and do not require a font download or installation. No font binary or private deployment material is included.

The built production server returned HTTP 200 with the correct MIME type and revalidating cache headers for the HTML page, SVG/ICO favicons and all three PNG icon sizes without requiring authentication. The protected status API still returned HTTP 401 without credentials.

Build/typecheck, lint and public-boundary checks passed, along with 45 unit tests, 49 JavaScript tests, 8 Python tests and 52 PostgreSQL tests against a disposable database. No new product dependency was added. PR CI verifies the committed result separately.

Independent read-only GPT-6.1 Sol review found no substantive issue with the artwork, self-contained wordmarks, static routes, provenance or scope. The reviewer inspected the preview but did not independently fetch the font or perform browser/production tests. This document does not claim production deployment.
