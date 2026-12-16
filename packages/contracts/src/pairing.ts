// SPDX-License-Identifier: Apache-2.0
import {z} from '@hono/zod-openapi';
import {EntityId} from './rooms.js';

const Name=z.string().trim().min(1).max(100).regex(/^[^\p{Cc}]+$/u);
export const PairingCode=z.string().regex(/^[A-F0-9]{4}-[A-F0-9]{4}-[A-F0-9]{4}$/);
export const CredentialHash=z.string().regex(/^[a-f0-9]{64}$/);
export const AgentKind=z.enum(['codex','claude','hermes','custom']);
export const PairingAgent=z.strictObject({localId:EntityId,name:Name,kind:AgentKind});
export const PairingAgents=z.array(PairingAgent).min(1).max(16).refine(items=>new Set(items.map(item=>item.localId)).size===items.length,'Duplicate local agent');
// replacesRunnerId: a disconnected connection this pairing takes over, keeping its agents.
export const PairingCreate=z.strictObject({roomId:EntityId.nullable().default(null),replacesRunnerId:EntityId.nullable().default(null)});
export const PairingCreated=z.strictObject({id:EntityId,code:PairingCode,expiresAt:z.iso.datetime()});
export const PairingClaim=z.strictObject({code:PairingCode,credentialHash:CredentialHash,deviceName:Name,agents:PairingAgents});
export const PairingRegistration=PairingAgent.extend({id:EntityId});
export const PairingState=z.enum(['waiting','review','approved','rejected','expired','disconnected']);
export const PairingView=z.strictObject({id:EntityId,roomId:EntityId.nullable(),status:PairingState,expiresAt:z.iso.datetime(),deviceName:Name.nullable(),agents:z.array(PairingAgent),fingerprint:z.string().nullable(),runnerId:EntityId.nullable(),registrations:z.array(PairingRegistration),replaces:z.strictObject({id:EntityId,name:z.string()}).nullable().default(null)});
// The command name the connector is installed as, shown in setup commands.
export const ConnectorInfo=z.strictObject({command:z.string().regex(/^synauta(-[a-z0-9-]+)?$/)});
export const ConnectionRename=z.strictObject({name:Name});
export const PairingApprove=z.strictObject({fingerprint:z.string().regex(/^[A-F0-9]{4}(?:-[A-F0-9]{4}){3}$/)});
export const PairingPoll=z.strictObject({id:EntityId});
export const PairingClaimed=z.strictObject({id:EntityId,expiresAt:z.iso.datetime(),fingerprint:z.string()});
export const PairingPolled=z.strictObject({status:PairingState,runnerId:EntityId.nullable(),registrations:z.array(PairingRegistration)});
// A computer asks to connect without a code; the owner approves it in a signed-in browser.
export const DeviceRequestCreate=PairingClaim.omit({code:true});
export const DeviceRequestCreated=z.strictObject({id:EntityId,expiresAt:z.iso.datetime(),fingerprint:z.string()});
export const DeviceRequestView=z.strictObject({id:EntityId,status:z.enum(['waiting','approved','rejected','expired']),expiresAt:z.iso.datetime(),deviceName:Name,agents:z.array(PairingAgent),fingerprint:z.string(),pairingId:EntityId.nullable(),connectionId:EntityId.nullable().default(null)});
// An existing connection asking to add agents; it authenticates with its own credential.
export const AgentRequestCreate=z.strictObject({agents:PairingAgents});
export type DeviceRequest=z.infer<typeof DeviceRequestView>;
export type PairingAgentInput=z.infer<typeof PairingAgent>;
export type AgentPairing=z.infer<typeof PairingView>;
