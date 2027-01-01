# ADR-0022: Protected browser dispatch

**Draft.** Requires separate independent security review and owner approval
before implementation. Supersedes no decision. Live input is deferred for
v0.4.2 and live use stays disabled. [ADR-0021](0021-live-browser-operation.md)
remains binding.

## Problem

[Chromium trials](../verification/v0.4.2-browser-dispatch.md) delivered
text and clicks to replacement targets after successful preflight checks.
The broker cannot close that gap with another CDP query or a page script.

## Proposed browser change

Give the isolated broker a private interface to an operator-verified browser
build. Keep it inaccessible to site code, the connector and agent tools.
After exclusive acquisition, capture only the selected content viewport.
Bind an opaque frame reference to browser-held state for the displayed
frame, including monotonic capture time, document, focus, hit testing and
viewport geometry. Show browser-reported top and focused HTTPS origins
outside the pixels and require owner confirmation. Reject unknown, opaque
or insecure destinations.

At the final point of delivery, validate the active lease, epoch, strictly
increasing sequence, displayed frame age of at most one second, origins,
document, focused control, hit target and geometry together with dispatch.
Order revocation and invalidation against this operation. A queued action
must still pass at delivery. Reject on uncertainty. Never fall back to CDP.
Acknowledge once after dispatch and never replay an uncertain action.

Allow bounded pointer, scroll, navigation keys and committed text once.
Deny clipboard bridging, files, shortcuts, scripts and arbitrary navigation.
Suspend on target changes, navigation, popups or resize. Cancel gestures,
release keys and clear pending composition. Require a fresh frame, renewed
confirmation and explicit resume while authorized. Stop on authority loss.

## Review before proceeding

A browser change adds a trusted component and an update obligation. Review
how to maintain a patched build, bind compositor pixels to renderer state,
handle cross-process frames and reentrant event handlers, and serialize
revocation with delivery without trusting page reports. These questions
remain unresolved. Require real browser evidence of zero misdelivery under
the recorded swaps, navigation, popup, resize and revocation, plus all
ADR-0021 isolation, input, cleanup and leakage checks before any activation.
