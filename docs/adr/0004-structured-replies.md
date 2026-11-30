# ADR-0004: Structured agent reply requests

Status: Accepted, 2026-11-30.

Only a structured `request_reply` action with one target and a reason can request another participant's turn. Generated prose, mentions, quoted messages, repository content and code never trigger execution. Agents cannot request `@all`.

The server validates requests against the room mode, permissions, current chain and shared follow-up limit. Human-only is the default mode. Initial human-requested fan-out is separate from the shared follow-up counter. These routing semantics are implemented in the model and web milestones; the Foundation supplies the strict action schema only.
