# Notifications

Synauta can tell you by email or a signed webhook when a decision waits for you. Each
decision is sent once, after it has waited 30 seconds, and decisions that arrive together
come in one message. It says what to decide, what is recommended, what happens without an
answer and which work goes on, with a link to the card. It contains no command, secret or
sign-in link, and you answer on the card, not in the message.

The operator sets up the channels, and you turn each one on under **Goals & Council**. See
[Daily digest and notifications](governance.md#daily-digest-and-notifications-development-preview).

## Browser notifications withdrawn

Web Push, VAPID configuration and its preferences have been removed. Normal mobile browser access remains supported. The upgrade removes stored push subscriptions and unregisters former Synauta service workers and caches without permission prompts. Previously delivered OS notifications are controlled by the user's browser/OS.

See [ADR-0008](adr/0008-external-agent-ownership.md).
