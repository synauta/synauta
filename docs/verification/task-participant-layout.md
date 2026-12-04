# Task participant selector layout verification

Date: 2026-12-04. This is a presentation repair following the hosted 0.2.0-rc.3 trial. The owner authorized merge and deployment on 2026-12-04. Source manifests, runtime identities, shrinkwrap and inventory now target server-v0.2.0-rc.4; the published npm connector remains 0.2.0-rc.1. Activation must still be verified separately.

## Problem and change

The settings form's full-width input rule also stretched native checkboxes. The generic checkbox label class inherited pale text intended for the dark sidebar. Together, these placed the controls far away from squeezed participant names on a light task panel.

Exclude checkbox inputs from the full-width rule. Give task-panel checkboxes an explicit 16-pixel size and non-shrinking flex basis, with readable text. Participant labels form compact, left-aligned rows with a 44-pixel minimum height, a selected background, and wrapping names. Native checkbox semantics, label activation, disabled state and keyboard focus are retained. Related weekday, reference and confirmation controls receive the same size and text correction. Selection and execution logic are unchanged.

## Validation

- Workspace build and test typecheck: passed.
- Lint, public-content, implementation boundaries, licenses and package inventory: passed.
- Unit tests: 91 passed. Node packaging/operations tests: 86 passed.
- Dedicated PostgreSQL integration tests: 113 passed. Legacy Python tests: 8 passed.
- Independent read-only review by GPT-6.1 Sol: no actionable findings in the layout. The final rc.4 metadata, closure checklist and private rollout scripts were also reviewed; one historical-version wording correction was applied.
- Actual compiled web application in Chrome with a synthetic local room: inspected screenshots at the default 1456-pixel viewport and a 390 × 844 viewport. Checkboxes remained 16 × 16 pixels. The narrow dialog had equal scroll/client widths (356 pixels), with no horizontal overflow.
- Select-all selected the three enabled fixtures and left a fourth disabled fixture unchecked. Clicking a participant name toggled its checkbox; Space toggled it back. A long disabled name wrapped beside its control. Selection highlighting and the focus indicator remained visible.
- Weekly weekday labels and the multiline confirmation label stayed aligned on the narrow viewport. A successful schedule preview enabled confirmation; confirmation enabled Create schedule. No task or schedule was submitted in this visual check.

The fixture used synthetic agents only. Its attachment service was omitted, and the resulting unrelated attachment error banner was dismissed before checking the form. No production account, room, agent or schedule was changed. The temporary viewport was reset and the preview tab closed.

## Acceptance boundaries

The owner reported that agent execution worked well in the latest real trial. This is useful multi-agent execution feedback; it is not separate confirmation of automatic refresh, all M2–M4 flows, second-user isolation, or final 0.2 acceptance. Those remaining acceptance items are unchanged.
