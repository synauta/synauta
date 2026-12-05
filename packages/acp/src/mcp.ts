// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { ArtifactRequest, CouncilDecisionRequest, HandoffRequest, WorkReport, WorkFeatures, ROOMS_VERSION } from '@synauta/contracts';
import { fileURLToPath } from 'node:url';

export async function serveRoomTools() {
  const url = new URL(process.env.SYNAUTA_ROOM_TOOL_URL ?? '');
  const token = process.env.SYNAUTA_ROOM_TOOL_TOKEN ?? '';
  if (url.origin !== `http://127.0.0.1:${url.port}` || url.username || url.password || url.pathname !== '/request-reply' || url.search || url.hash || !/^[a-f0-9]{64}$/.test(token)) throw new Error('Invalid room tool connection');
  const server = new McpServer({name: 'synauta-room', version: ROOMS_VERSION});
  server.registerTool('request_reply', {
    description: 'Invite another participant in the current Synauta room to reply after your response. Only available in collaborative rooms. This does not grant work permissions.',
    inputSchema: {turnId: z.uuid().describe('The current Synauta turn ID supplied with the room message.'), target: z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/), reason: z.string().min(1).max(2000)},
  }, async ({turnId, target, reason}) => {
    try {
      const response = await fetch(url, {method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
        headers: {authorization: 'Bearer ' + token, 'content-type': 'application/json'},
        body: JSON.stringify({type: 'request_reply', turnId, target, reason})});
      return {content: [{type: 'text', text: response.ok ? 'Reply invitation queued for the current room.' : 'Reply invitation unavailable for this turn.'}], isError: !response.ok};
    } catch { return {content: [{type: 'text', text: 'Room connection unavailable.'}], isError: true}; }
  });
  const features=WorkFeatures.parse(JSON.parse(process.env.SYNAUTA_ROOM_FEATURES ?? '[]'));
  if(features.includes('governance-decisions'))server.registerTool('propose_decision',{
    description:'Propose a structured decision for the current Council. The server classifies its level and records it after your successful reply. This never grants permission for external actions.',
    inputSchema:{...CouncilDecisionRequest.shape,turnId:z.uuid()},
  },async input=>{
    try {const response=await fetch(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(5000),headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({...input,type:'propose_decision'})});
      return {content:[{type:'text',text:response.ok?'Decision queued for validation after this turn. It is not approval to execute.':'Decision unavailable for this turn.'}],isError:!response.ok};
    }catch{return {content:[{type:'text',text:'Room connection unavailable.'}],isError:true};}
  });
  if(features.includes('task-handoff'))server.registerTool('handoff_task', {
    description:'Queue a defined task for another participant after this task turn succeeds. Collaborative task turns only. The server validates and records acceptance or rejection; this does not grant permissions or complete the parent task.',
    inputSchema:{...HandoffRequest.shape,turnId:z.uuid()},
  },async input=>{
    try {
      const response=await fetch(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(5000),headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({...input,type:'handoff_task'})});
      return {content:[{type:'text',text:response.ok?'Task handoff queued for validation with your successful reply. Inspect the room task history for acceptance or rejection.':'Task handoff unavailable for this turn.'}],isError:!response.ok};
    }catch{return {content:[{type:'text',text:'Room connection unavailable.'}],isError:true};}
  });
  if(features.includes('work-status'))server.registerTool('report_work_status',{
    description:'Report concise public progress for the current turn: working, blocked, or awaiting permission. Do not include secrets, local paths, private reasoning or tool arguments. This never approves permissions or completes a task.',
    inputSchema:{...WorkReport.shape,turnId:z.uuid()},
  },async input=>{
    try {const response=await fetch(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(35000),headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({...input,type:'work_status'})});
      return {content:[{type:'text',text:response.ok?'Public progress reported.':'Progress report unavailable for this turn.'}],isError:!response.ok};
    }catch{return {content:[{type:'text',text:'Room connection unavailable.'}],isError:true};}
  });
  if(features.includes('artifacts'))server.registerTool('publish_artifact',{
    description:'Share explicitly selected content as an attachment with your successful reply. Pass UTF-8 text or canonical base64 bytes; no local file paths. Maximum eight files and 20 MB total, subject to room limits. This queues publication; it does not mean upload has completed. Never share credentials or unrelated private data.',
    inputSchema:{...ArtifactRequest.shape,turnId:z.uuid()},
  },async input=>{
    try {const response=await fetch(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(35000),headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({...input,type:'publish_artifact'})});
      return {content:[{type:'text',text:response.ok?'Artifact queued for publication with your successful reply.':'Artifact unavailable: check turn, filename, encoding, file count and size.'}],isError:!response.ok};
    }catch{return {content:[{type:'text',text:'Room connection unavailable.'}],isError:true};}
  });
  await server.connect(new StdioServerTransport());
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  serveRoomTools().catch(() => {console.error('Room tool connection failed.'); process.exitCode = 1;});
}
