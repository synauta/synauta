# Notifications

Synauta can send optional Web Push notifications when a participant replies, a discussion pauses at a limit, or a run fails or is interrupted. The setting applies to all rooms in the owner's workspace, separately for each browser. Plain notes, streaming fragments, cancelled runs and late results do not send reply notifications.

## Enable a browser

After the operator configures push, sign in and open **Notifications** in the sidebar. Choose **Turn on notifications** and accept the browser permission prompt. Permission is requested only after this action. On iPhone or iPad, first use **Add to Home Screen**, then open the installed app. An HTTPS deployment and a browser with the Push and Web Locks APIs are required; localhost is suitable for development. See [WebKit's Home Screen Web Push requirements](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/).

Notifications show fixed English status text. They do not contain room titles, participant names, prompts, responses, filenames or provider errors. Clicking a notification opens the corresponding room, which still requires application login. An existing app window is focused without reloading its draft. Use the room's existing Stop control after opening it.

**Turn off notifications** deletes this browser's server subscription and queued deliveries before unsubscribing in the browser. Signing out through Synauta attempts the same cleanup and invalidates pending permission prompts across tabs. A shared browser lock orders subscription changes and logout; a non-secret local-storage marker prevents a delayed prompt in another tab from re-enabling push. A cleanup failure never prevents session logout; the sign-in screen then advises disabling notifications in browser settings. A notification already accepted by the browser's push service can still arrive. Browser/device settings can block notifications independently; **Check again** refreshes their status. Returning to an open app or signing in renews an already-consented subscription, but never requests permission automatically.

## Configure a server

Before starting Compose for the first time, generate a VAPID identity in a new or empty private directory:

```sh
node scripts/setup-push.mjs --subject https://synauta.example/contact --directory .local/push
```

Use a real public contact URL or a `mailto:` contact address for the installation. The helper creates `push.json` and a separate `private-key`, both mode `0600`, inside a mode `0700` directory. It accepts an empty directory previously created by Compose, refuses symlinks or nonempty directories, and never overwrites keys. Preserve an existing identity when upgrading; do not generate a fresh key on every deployment.

Set the following non-secret environment variable in the private deployment environment:

```sh
PUSH_CONFIG_FILE=/run/synauta-push/push.json
```

Both Compose templates mount `.local/push` read-only. For a direct Node process, set `PUSH_CONFIG_FILE` to the private configuration's actual path. Omit it to keep push disabled. A configured but unreadable, mismatched or insecure private key causes startup to fail with a sanitized error. Apply committed migrations before starting the upgraded server. No external push account, provider API token or paid messaging service is needed.

Retain the VAPID files in the operator's private secret backup. Database backups contain subscription capability URLs and encryption material and must remain private. They are never included in room exports. The generic database-and-attachment backup does not include the VAPID files. If the VAPID identity must change, browsers detect the change on their next authenticated visit, remove their old subscription, and require an explicit enable action again.

## Delivery and boundaries

- Run events and delivery records commit together. New subscribers receive future events only. The queue is shared by model replies and remote runner completions.
- Each subscription/event pair is queued once. A lease and attempt counter fence concurrent workers and stale acknowledgments. Delivery is at least once: a crash after external acceptance and before database acknowledgment can cause a retry. Stable event topics and notification tags reduce duplicate visible notifications; exactly-once external delivery is not promised.
- Transient failures and HTTP 429/5xx retry with a bounded backoff, up to six attempts. HTTP 404/410 removes the expired subscription. Other permanent HTTP errors stop that delivery. Records older than 24 hours are removed; the push-service TTL is one hour. Push does not replace the room's durable history.
- Each owner can register up to 16 browser subscriptions. They expire after at most 30 days without an authenticated renewal. No heartbeat, session token or conversation text is sent to the push provider.
- Subscription mutations use the existing owner authorization, rate limits, request-size limit and browser same-origin/CSRF checks. Endpoint URLs are private capabilities. The sender allows only the standard Google, Mozilla, Apple and Windows push hosts, HTTPS on the default port, and valid P-256 subscription keys. Arbitrary URLs, local addresses, embedded credentials and redirects are not supported.
- Payloads use the Web Push library's `aes128gcm` encryption and per-request VAPID signing, with a five-second network timeout. Provider response bodies and endpoint URLs are not logged. See the [Web Push library](https://github.com/web-push-libs/web-push) and [Push API lifecycle](https://developer.mozilla.org/en-US/docs/Web/API/Push_API).

Automated queue and service-worker tests do not establish real phone delivery. Complete physical iOS/Android background, notification, login and Stop checks against the selected hosted release before declaring the mobile acceptance criterion complete.
