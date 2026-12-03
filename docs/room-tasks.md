# Room tasks and schedules (M1 candidate)

This feature is under development for Synauta 0.2. It is not part of released 0.1.0 until a reviewed candidate is deployed. It uses existing room participants and the v1 connector protocol. No new agent, account, model or credentials are created.

## Create a request

Open a room and select **Tasks & schedules → New task**. Choose an existing participant, enter a title and instructions, and optionally describe the expected result. Reference up to eight shared messages and eight shared attachments from this room. Message references include explicit 500-character excerpts; normal room context limits still apply. A request that cannot fit fails visibly instead of silently dropping its instructions.

Choose **Run now**, **Once**, **Daily**, or **Weekly**. For a schedule, enter the IANA timezone and local time, then select **Preview next runs**. The preview shows the next three occurrences, or the single one-time occurrence, with UTC timestamps. Review and confirm before saving. Saving a schedule does not run a separate immediate test.

The default policy is **Wait up to 24 hours**. The deadline starts at the original due time and includes time spent offline, paused, or behind other work. **Skip** skips unavailable work at its first evaluation; otherwise the agent must claim it within one minute of the original due time. At the exact deadline, a request is expired. The maintenance loop records due work; exact-time execution is not guaranteed.

Keep the agent computer and its Synauta connection running. Your browser can be closed. The request uses the existing agent's account, permissions and tools, and may incur normal charges. Synauta does not wake a computer or approve permission prompts.

## Review results

Each task creates a visible room entry. **View task** shows its request, attempts, replies and event history. Waiting diagnostics distinguish an offline agent, paused room, room congestion and an unclaimed request. Running means the delivery is active, not detailed tool progress.

**Reply received** means execution and admitted follow-ups succeeded. Review the result and choose **Accept as completed** yourself. Failed, interrupted or paused work is **Needs attention**. Paused work must be stopped or continued through the existing room controls before retrying. Partial and late replies remain visible.

**Retry task** creates a new attempt with the original instructions and participant, and a fresh 24-hour window. Acknowledge that previous external actions may already have happened. Unknown outcomes are never automatically retried. Completed tasks stay historical; create a new task for further work.

**Cancel task** cancels a waiting request or asks active execution to stop. Cancellation is best effort and cannot undo external actions. Its active slot remains occupied until the old execution settles or its lease expires.

## Manage future work

**Schedules** contains saved definitions and revision history. **Run now** shares the schedule's single active slot but does not move its calendar. While an occurrence, manual run or retry is active, a new due occurrence is skipped with a link to the earlier task. A terminal reply awaiting owner acceptance does not block the next cycle.

**Pause schedule** or **Archive schedule** cancels never-started requests but lets already claimed work finish. Cancel the task separately if needed. **Resume future runs** selects the next future occurrence and never replays the pause interval. Editing creates an immutable revision, cancels never-started requests and preserves running instructions. Editing a finished one-time schedule leaves it paused; explicitly resume its new future time.

Room pause blocks claims without extending deadlines. Room archive pauses schedules and cancels pending work; restoration does not resume schedules. Disabling a participant or revoking its connection pauses its schedules and marks pending work for attention. Temporary disconnection only waits within the deadline.

Daily/weekly schedules preserve local wall time. Nonexistent daylight-saving times are skipped; repeated times run at the first occurrence only. One-time ambiguous input requires a first/second choice; nonexistent input is rejected. After downtime, only the latest due occurrence can wait within its remaining window. Earlier occurrences form a bounded missed-range audit event, never a replay burst.

## Hosting and recovery

Requests, schedules, revisions, occurrences, attempts and events are PostgreSQL operational data covered by database backups. They never belong in public Git. Attachments retain the configured deployment storage and owner/room authorization.

Migrate before starting the server. Maintenance has one in-flight pass per process; PostgreSQL locks and uniqueness constraints also serialize multiple servers. Readiness fails if maintenance fails. Shutdown drains maintenance before closing the pool. Restored pending schedules follow the same bounded downtime policy; restoration does not authorize retries of started work.

The v1 runner/ACP request and completion format is unchanged. Existing 0.1.0 clients receive ordinary bounded room context. Structured handoff, detailed work status and explicit agent artifact publication are separate later milestones.
