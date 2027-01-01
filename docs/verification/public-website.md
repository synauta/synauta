# Public website verification

The static introduction lives in `website/public/`. It uses the existing Synauta identity and links only to the public repository and same-page navigation. There is no hosted-app sign-in, registration, JavaScript, form, tracking, external font or live room data. The three-person example is explicitly fictional.

## Checks

- Repository license/SPDX and public-content checks passed.
- Local HTTP preview returned 200 and all referenced images loaded.
- Browser visual checks passed at 1440 px and 390 px. At 320 px, the document had no horizontal overflow. The page uses semantic headings, navigation, a skip link, alt text and visible keyboard focus.
- Every repository link targets `https://github.com/synauta/synauta`.
- GPT-6.1 Sol independently reviewed the public page and private deployment preparation. The only finding was a private runbook command that appended an extra nginx executable to a fixed entrypoint; it was corrected before deployment.

The website introduces existing capabilities without promising arbitrary agent compatibility, native history import, automatic permission grants, scheduling or production signup. Product server code, npm artifacts and active agent connections are outside this change. Host-specific deployment evidence belongs in private operations records.
