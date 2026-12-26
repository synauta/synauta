// SPDX-License-Identifier: Apache-2.0
import {z} from '@hono/zod-openapi';
import {EntityId} from './rooms.js';

const Name=z.string().trim().min(1).max(100).regex(/^[^\p{Cc}]+$/u);
export const CredentialHash=z.string().regex(/^[a-f0-9]{64}$/);
export const AgentKind=z.enum(['codex','claude','hermes','grok','custom']);
export const PairingAgent=z.strictObject({localId:EntityId,name:Name,kind:AgentKind});
export const PairingAgents=z.array(PairingAgent).min(1).max(16).refine(items=>new Set(items.map(item=>item.localId)).size===items.length,'Duplicate local agent');
export const PairingRegistration=PairingAgent.extend({id:EntityId});
export const PairingState=z.enum(['waiting','review','approved','rejected','expired','disconnected']);
// The command name the connector is installed as, shown in setup commands.
export const ConnectorInfo=z.strictObject({command:z.string().regex(/^synauta(-[a-z0-9-]+)?$/)});
export const ConnectionRename=z.strictObject({name:Name});
const Fingerprint=z.string().regex(/^[A-F0-9]{4}(?:-[A-F0-9]{4}){3}$/);
// reconnects: a disconnected computer of the approving owner that this request takes over, keeping its agents.
export const PairingApprove=z.strictObject({fingerprint:Fingerprint,approvalExpiresAt:z.iso.datetime().optional(),reconnects:EntityId.nullable().default(null)});
export const PairingPoll=z.strictObject({id:EntityId});
export const PairingPolled=z.strictObject({status:PairingState,runnerId:EntityId.nullable(),registrations:z.array(PairingRegistration)});
// A computer asks to connect; the owner approves it in a signed-in browser. Only
// the hash of the credential the computer generated is sent. previousAgent names
// an agent of an earlier connection on this computer, a hint for reconnecting it
// that only the approving owner can resolve.
export const DeviceRequestCreate=z.strictObject({credentialHash:CredentialHash,deviceName:Name,agents:PairingAgents,previousAgent:EntityId.nullable().default(null)});
const ConnectionRef=z.strictObject({id:EntityId,name:z.string()});
export const DeviceRequestCreated=z.strictObject({id:EntityId,expiresAt:z.iso.datetime(),fingerprint:z.string()});
export const DeviceRequestView=z.strictObject({id:EntityId,approvalExpiresAt:z.iso.datetime().nullable().optional(),status:z.enum(['waiting','approved','rejected','expired']),expiresAt:z.iso.datetime(),deviceName:Name,agents:z.array(PairingAgent),fingerprint:z.string(),pairingId:EntityId.nullable(),connectionId:EntityId.nullable().default(null),
  // The disconnected computer this request reconnects (suggested while waiting, chosen once approved), and the ones it could.
  reconnects:ConnectionRef.nullable().default(null),reconnectable:z.array(ConnectionRef).default([])});
// An existing connection asking to add agents; it authenticates with its own credential.
export const AgentRequestCreate=z.strictObject({agents:PairingAgents});
export type DeviceRequest=z.infer<typeof DeviceRequestView>;
export type PairingAgentInput=z.infer<typeof PairingAgent>;
