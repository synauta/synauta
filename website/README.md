# Synauta public website

A static English-language introduction to Synauta. It links to the public repository and deliberately has no hosted-app login, registration, forms, tracking, JavaScript or external fonts. The conversation is a fictional illustration, not a transcript or a capability benchmark.

Serve only `public/` as the document root. Do not serve the repository root. No build, package installation, API, database or agent connection is needed. The supplied `nginx.conf` listens on container port 8080 and works as an unprivileged user with a read-only filesystem and a writable `/tmp`. The hosting operator chooses the external port and domain routing separately.

For a local preview, run `python3 -m http.server 4175 --bind 127.0.0.1 --directory website/public` from the repository root. This preview server is not the production server. Verify desktop and narrow-screen layouts, keyboard focus, the GitHub links, favicon, HTTP status codes and the absence of app sign-in links before publishing.

The website follows the root AGPL-3.0-only license. Copied brand assets retain the [brand guidelines](../brand/README.md) and third-party font-outline notice in `public/assets/Inter-LICENSE.txt`; no extra trademark rights are granted. Assets are copied unchanged from `brand/` and the existing web touch icon. Real deployment topology and operational records belong in a separate private repository.
