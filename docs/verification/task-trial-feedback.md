# Task trial feedback verification

The owner reported that a scheduled reply became visible only after a page reload, requested task recipients comparable to room `@all`, and asked for clearer task results. This change repairs live recovery and task presentation and adds explicit, saved multi-recipient requests. It does not activate a real schedule or change any room mode or agent permission.

## Behavior

- Room SSE keeps transient drafts; persisted history also catches up every 15 seconds while visible. Silent streams are recreated after the heartbeat grace period. Visibility restoration, connectivity restoration and closing task details synchronize immediately. Stale callbacks after switching rooms are ignored.
- Streaming responses explicitly retain private, no-store, no-transform headers after the framework constructs the response.
- Tasks accept up to 16 explicit recipients; the legacy single `participantId` remains supported. The web's all-current shortcut saves the displayed list. Future members are not automatically included.
- Multi-recipient requests wait outside the FIFO until all selected connections are available, then use one ordered existing chain. Skip applies to the whole occurrence. Human-led permits direct owner selection of multiple participants and still rejects agent invitations.
- Room history identifies task messages without changing their storage or context. Expandable task cards sort by latest activity, so a completed reply stays visible after intervening discussion. Late-reply warnings remain visible.
- Task details render safe Markdown, display recipient names and both timing meanings, and link back to the associated room messages.
- Schedule creation explains the preview prerequisite beside the controls and submit button. Confirmation remains disabled until an upcoming run is previewed; time changes and preview retries clear confirmation. Empty or failed previews cannot enable submission.

## Validation

- Typecheck/build, lint, public-boundary, license and package-inventory checks passed.
- 91 unit tests and 86 Node configuration/operations/packaging checks passed.
- 113 database tests passed against an isolated PostgreSQL database. New coverage includes concurrent fan-out admission, partial/first-recipient failure, cancellation, fixed recipients, invalid cross-room recipients, retry, offline waiting without FIFO blockage, and task messages arriving over an already-open HTTP SSE stream.
- Browser verification used only synthetic participants in an isolated local room. Selecting all in Human-led produced exactly two formatted replies. The task detail showed both, and View in room returned to and expanded the matching discussion without a page reload. Collapse retained the reply count and latest respondent.
- Independent GPT-6.1 Sol review found two presentation regressions (old-position task grouping and missing late-result warnings). Both were corrected with regression coverage; re-review reported no remaining actionable findings.

## Schedule form follow-up

The owner reported that Create schedule stayed disabled. Read-only inspection of the live rc.2 form confirmed that confirmation was checked but no timing preview existed. The missing prerequisite was not explained. A synthetic Chrome browser check now verified two selected recipients, the initial prerequisite guidance, successful preview and confirmation enabling Create schedule, invalid-timezone preview failure clearing confirmation and blocking submission, then corrected preview and successful creation of a daily schedule. No production schedule was submitted. This follow-up also passed typecheck/build and lint; independent GPT-6.1 Sol review reported no actionable findings.

## Release and owner acceptance

The candidate source and package versions are 0.2.0-rc.3, for a proposed server-v0.2.0-rc.3 release. This is a reviewed implementation, not a claim of publication or production activation. Existing npm releases are unchanged. After the approved server deployment, the owner should run one short multi-recipient scheduled report and verify live delivery, both results, and navigation. Existing v1 connectors support direct scheduled recipients. Structured child-task handoff, reported work status and artifact publication still require an upgraded and restarted 0.2 connector; this change does not claim those owner trials are complete.
