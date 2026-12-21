# ADR-0010: Guided connection of existing agents

Status: Accepted by the owner on 2026-12-01 through approval of the proposed Room-first connection flow.

Amended in 0.4.2: the pairing code is removed. A computer asks to connect with
`synauta connect URL`, which sends only the hash of the credential it generated;
the signed-in owner approves the request in the browser after comparing the
fingerprint. Reconnecting a disconnected computer uses the same request: the
owner chooses the computer it reconnects on the approval page. The rest of this
decision stands; read "pairing request" below as that request.

## Decision

Users start from **Add agent** in a Room or the account's agent library. Already connected agents can be added directly. **Connect an existing agent** creates a short-lived, owner-scoped pairing request. A terminal setup wizard runs on the machine where the user operates their agents, asks which installed ACP entry points and working directories to use, and guides pairing in the authenticated browser. It saves the Synauta connection files privately; users need not handle instance IDs or long-lived tokens.

The local machine generates its connection credential. Only its hash enters the pairing proposal. A short pairing code locates the request but cannot authorize a connection: the signed-in owner must review and approve the immutable device/agent proposal, including a matching fingerprint. Approval atomically creates the connection and registrations. Polling with proof of credential possession returns the approved IDs, never external credentials or executable configuration. Repeated approval and polling are idempotent. Approved proposals can be recovered for 24 hours after their deadline; recovering an expired claim also requires the locally saved credential as bearer proof. Pending requests expire; rejection and disconnect prevent activation. Existing connection tokens cannot be reused to pair a new connection.

Pairing routes have narrow method/path boundaries, request limits and no-store responses. Owner approval uses the existing owner authentication and browser CSRF rules. Pairing or runner credentials never authorize owner routes. The code is temporary; all long-lived state remains outside repositories in private local files. Commands, arguments, executable selection and working directories never come from server responses or Room messages.

## Agent ownership

Preserve each selected agent's existing account, model, tools, permissions and billing. No external authentication files are read or copied. When a supported adapter needs an explicit existing harness executable, the local configuration can name that executable through an allowlisted harness selector, not arbitrary environment or model overrides. Missing adapters receive explicit installation guidance; setup does not silently install a replacement harness.

The wizard distinguishes ACP initialization from a real reply test. A short reply test uses the selected agent's normal account only after the local user chooses it. The foreground connection retains the agent's original permission choices. There is no mandatory read-only sandbox or unattended approval grant. An agent can participate without a repository binding.

Pairing does not add agents to a Room automatically: the user selects the registered agent and its Room identity. Register once, then reuse in other Rooms with separate conversations. Removing a participant from one Room is different from disconnecting the machine. Headless machines can display the same browser pairing code for approval on another device.

## Delivery boundary

This milestone adds server pairing, the local setup wizard, clear web onboarding and source/installed-candidate instructions. The previously published npm configuration alpha must not be advertised as the new connection client. Package publication and hosted activation remain separately reviewed release actions. Scheduling, task management, new model accounts and durable cross-harness session resume are outside this decision.
