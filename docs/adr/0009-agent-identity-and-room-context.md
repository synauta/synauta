# ADR-0009: Agent identity and room conversation context

Status: accepted by the product owner on 2026-12-01.

Synauta brings multiple user-owned agents, including different kinds of agents, together to discuss and perform work. Each participant retains its existing model configuration, harness, tools, execution environment, permissions, safety policy and billing. Synauta provides coordination and shared room context.

An existing agent is not the same thing as an existing conversation. A participant may begin a new conversation for a room. Attaching to a currently running chat, importing earlier transcripts, or preserving an old conversation ID is not a v0.1 requirement. Contitext may provide project continuity independently.

This corrects the overly restrictive existing-session wording introduced with ADR-0008. Creating a room conversation or starting a user-selected agent's normal protocol process does not by itself create a replacement agent. Synauta must not substitute its own model client, provision another harness, acquire external credentials, or change the agent's authority. The agent continues to load its own configuration through its normal mechanisms.

Evaluate ACP as an integration interface on that basis. A vendor SDK inside an external adapter is not, by itself, a reason to accept or reject the adapter. Verify that the integration preserves the user's selected agent and its capabilities and permissions. Never silently substitute a new Synauta-configured model or auto-approve the agent's work. The earlier Synauta-owned model/SDK experiment remains retired.

Acceptance requires two independently configured user-owned agents to join a room, receive messages, reply and invite one another while retaining their existing capabilities and permission boundaries. An agent without repository access must still be able to discuss work. Fresh room conversations are valid for this acceptance; importing past conversations is unnecessary. ACP support remains under evaluation until this behavior is demonstrated.
