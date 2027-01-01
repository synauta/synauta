# Notification verification

Historical record: model/SDK execution and passkey/PWA/push assumptions are superseded by [ADR-0008](../adr/0008-external-agent-ownership.md). This record is not current setup guidance or proof of existing-agent integration.
Status: implementation prepared; hosted and physical-device acceptance pending.

This change implements the Web Push portion of the approved v0.1 Rev 2 requirements. It is independent of the standalone npm installer preparation. It does not publish packages, upgrade the hosted instance, configure a nightly backup or complete the licensing/CLA gate.

## Automated coverage

- A real PostgreSQL migration adds private browser subscriptions and a durable delivery outbox. The readiness check requires both tables.
- Model and runner completion share the event path. Tests cover successful replies, follow-up limit pauses, failed runs, lease-expiry interruptions, ignored duplicate completions, inert late/cancelled results and rollback with the original transaction.
- Concurrent workers claim once, recover an expired delivery lease, retry transient failures with backoff, stop at six attempts and remove expired capabilities. Subscription deletion removes pending deliveries. Owner boundaries, subscription limits, VAPID rotation and expiry are exercised.
- API tests reject unauthenticated requests, missing CSRF, hostile origins and arbitrary server-side destinations. Responses reveal neither private subscription keys nor endpoint capabilities.
- Unit tests generate real P-256/VAPID material, verify encrypted request construction without external delivery, enforce private-file permissions and key correspondence, and reject overwrite and malformed configuration without leaking values.
- Browser helper tests cover direct user-gesture permission, failed enable cleanup, renewal/disable ordering and stale VAPID subscriptions. Service-worker tests validate fixed English text, event tags, safe room links and focus without reloading an existing app. Existing private-cache exclusions remain tested.

All test credentials, destinations and conversations are synthetic. No browser push permission or production subscription is created by these tests.

## Required hosted acceptance

1. Deploy an explicitly approved image and migration with a preserved private VAPID identity. Verify authenticated configuration status and a disabled installation's fallback.
2. On a physical phone, install the PWA where required, sign in and enable notifications with a tap. Confirm the OS permission prompt and sidebar state.
3. Leave the app in the background on mobile data. Trigger a reply, a limit pause, a failed run and an interrupted run; inspect the lock-screen text for privacy and correct status.
4. Open a notification, authenticate when needed, verify its room and use Stop against a real active model/runner chain. Check background recovery and passkey login.
5. Disable notifications and sign out. Verify future events no longer enqueue for that browser. Repeat after a service restart and a transient network outage, without expecting exactly-once provider delivery.
6. Record observed platform/browser versions and results in private acceptance evidence. Do not commit device endpoints, keys, conversations or screenshots containing private data.

The v0.1 mobile requirement remains open until these checks pass. Nightly backups, two-host native-agent acceptance and licensing retain their separate gates.

## Implementation validation

The change passes 65 unit tests, 56 PostgreSQL tests, 43 legacy Node tests, eight Python tests and five SDK spike tests, plus build, strict typecheck, lint and public/implementation-boundary checks. Regenerating migrations produces no schema changes.

GPT-6.1 Sol independently reviewed the code and rechecked the fixes: pending notification permission must not re-enable a subscription during logout; optional push cleanup must not block authentication logout; and an empty Compose-created mount must permit VAPID setup. A follow-up review also covered cross-tab logout coordination through Web Locks and a shared non-secret lifecycle marker. The reviewer reported no remaining high-confidence blocker.

The built UI was checked at 390×844 and 1280×900 with a synthetic local workspace. Notification copy, control spacing and sign-out were verified. No real push permission was accepted and no external push delivery or physical-phone result is claimed. The temporary preview is not a deployment.
