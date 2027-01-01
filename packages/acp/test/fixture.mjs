// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
// A deterministic ACP harness. It has no model client or external credentials.
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {writeFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {createInterface} from 'node:readline';
import {readFile, appendFile, access, mkdir, rmdir} from 'node:fs/promises';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
const sessions = new Map(); const pending = new Map(); let next = 0;
const write = value => process.stdout.write(JSON.stringify({jsonrpc:'2.0', ...value})+'\n');
const record = value => process.argv[2] ? appendFile(process.argv[2], JSON.stringify(value)+'\n') : Promise.resolve();
const request = (method, params) => new Promise(resolve => {const id=++next;pending.set(id,resolve);write({id,method,params});});
const update = (sessionId, update) => write({method:'session/update',params:{sessionId,update}});
const text = (sessionId, text) => update(sessionId,{sessionUpdate:'agent_message_chunk',content:{type:'text',text}});
const tick = () => new Promise(resolve=>setTimeout(resolve,80));
// A permission mode as the three programs report it: --mode=OPTION:VALUE, and --keeps-mode for one that does not change it.
let mode = process.argv.find(a=>a.startsWith('--mode='))?.slice(7).split(':');
const modes = () => mode ? {configOptions:[{id:mode[0],name:'Mode',type:'select',currentValue:mode[1],options:[]}]} : {};
const lock = process.argv[2]+'.lock';
async function acquire() {
  if(!process.argv.includes('--serial'))return;
  for(;;){
    try { await mkdir(lock); return; }
    catch(error){ if(error.code!=='EEXIST')throw error; await tick(); }
  }
}
async function handle(message) {
  if (!message.method) {pending.get(message.id)?.(message.result);pending.delete(message.id);return;}
  const {id,method,params}=message;
  if(method==='initialize') {
    await record({type:'initialize',pid:process.pid,capabilities:params.clientCapabilities});
    if(process.argv.includes('--delay-initialize')) return;
    if(process.argv[3]==='state') {
      const dir=process.env[process.argv[4]];
      const memory=join(dir,'memory');
      const previous=await readFile(memory,'utf8');
      const signedIn=await readFile(join(dir,'identity'),'utf8');
      await appendFile(memory,'+'+process.pid);
      await record({type:'state',previous,signedIn,pid:process.pid,harness:process.env[process.argv[5]]===process.execPath});
    }
    if(process.argv[3]==='echo-local'){
      write({id,result:{protocolVersion:1,agentInfo:{name:process.env.LOCAL_MARKER,version:'1'},agentCapabilities:{}}});return;
    }
    write({id,result:{protocolVersion:1,agentInfo:{name:'synthetic-harness',version:process.argv.includes('--next-version')?'2':'1'},agentCapabilities:{promptCapabilities:{image:true,embeddedContext:true},...(process.argv.includes('--resume')?{sessionCapabilities:{resume:{}}}:{}),...(process.argv.includes('--load')?{loadSession:true}:{})}}});
  } else if(method==='session/new'||method==='session/resume'||method==='session/load') {
    // Like Grok Build: signed out, it starts and initializes, then refuses a session. A marker file stands in for a sign-in.
    if(process.argv.includes('--grok')) {
      const home=process.env.GROK_HOME;
      if(!await access(join(home,'signed-in')).then(()=>true,()=>false)){write({id,error:{code:-32000,message:'Authentication required',data:'no auth method id provided'}});return;}
      await record({type:'grok',home,args:process.env.FAKE_GROK_ARGS,memory:await readFile(join(home,'memory'),'utf8').catch(()=>'')});
      await appendFile(join(home,'memory'),'+');
    }
    // A reopened conversation keeps its id; load replays it first (P6).
    const sessionId=method==='session/new'?'fixture-'+process.pid+'-'+(sessions.size+1):params.sessionId;
    if(method==='session/load')text(sessionId,'REPLAYED_HISTORY_SENTINEL');
    if(process.argv.includes('--skip-mcp')) {await record({type:'skipped'});write({id,result:{sessionId}});return;}
    if (!params.mcpServers.length) {
      sessions.set(sessionId,{advisor:true});
      await record({type:'advisor',sessionId,tools:params.mcpServers});
      write({id,result:{sessionId}});return;
    }
    const tool=params.mcpServers[0];
    const client=new Client({name:'fixture-agent',version:'1'});
    const transport=new StdioClientTransport({command:tool.command,args:tool.args,env:Object.fromEntries(tool.env.map(({name,value})=>[name,value]))});
    await client.connect(transport);
    sessions.set(sessionId,{client,transport,prompt:null});
    await record({type:'session',method,sessionId,cwd:params.cwd,meta:params._meta});
    write({id,result:{sessionId,...modes()}});
  } else if(method==='session/set_config_option') {
    await record({type:'mode',option:params.configId,value:params.value});
    if(!process.argv.includes('--keeps-mode'))mode=[params.configId,params.value];
    write({id,result:modes()});
  } else if(method==='session/prompt') {
    if(process.argv.includes('--skip-mcp')) {await record({type:'unexpected-prompt'});return;}
    const session=sessions.get(params.sessionId);session.prompt=id;
    const input=params.prompt.filter(c=>c.type==='text').map(c=>c.text).join('\n');
    if(session.advisor){
      if(process.argv.includes('--paired')){
        await record({type:'advice-requested'});
        await acquire();
        await tick();
      }
      if(process.argv.includes('--no-advice'))process.exit(7);
      if(input.includes('fixture:exit-advisor'))process.exit(7);
      const decision=await request('session/request_permission',{sessionId:params.sessionId,toolCall:{toolCallId:'permission',title:'Synthetic operation'},options:[{optionId:'yes',name:'Allow once',kind:'allow_once'}]});
      await record({type:'advice',input,decision});
      text(params.sessionId,input.includes('Connection check.')?'ready':'Compare cost and timing. I recommend option A.');
      write({id,result:{stopReason:'end_turn'}});return;
    }
    // Prompts that continue a work turn in the same conversation (P6).
    if(input.startsWith('You ended your reply without submitting')||input.startsWith('Guidance from the room owner')){
      await record({type:'followup',sessionId:params.sessionId,input});
      if(input.startsWith('You ended')){const turnId=/turnId ([a-f0-9-]+)/.exec(input)[1];await session.client.callTool({name:'submit_turn_result',arguments:{turnId,result:{type:'ready_for_review',summary:'Finished after a reminder',checks:'Fixture',outputs:[]}}});text(params.sessionId,'<task-notification>\n<task-id>b2</task-id> done\n</task-notification>\nSubmitted now.');}
      else text(params.sessionId,'Guidance noted.');
      session.prompt=null;write({id,result:{stopReason:'end_turn'}});return;
    }
    const unanswered=input.includes('Nobody answered the permission request for this step in time, so it did not run: "Synthetic operation". This was not a refusal.');
    if(unanswered||input.includes('This step was not approved and did not run: "Synthetic operation"')) {
      await record({type:'went-on',unanswered});
      if(session.insists) {
        const decision=await request('session/request_permission',{sessionId:params.sessionId,toolCall:{toolCallId:'permission',title:'Synthetic operation'},options:[{optionId:'yes',name:'Allow once',kind:'allow_once'}]});
        await record({type:'permission',decision});write({id,result:{stopReason:'cancelled'}});return;
      }
      text(params.sessionId,'Went on without that step.');write({id,result:{stopReason:'end_turn'}});return;
    }
    // A setup check has no room context: answer as the third argument says.
    if(!input.includes('Shared room context follows as JSON:')){
      const mode=process.argv[3]??'ok';
      if(mode==='ask-first'){
        const paired=input.includes('check_connection');
        await record({type:'probe',paired,sessionId:params.sessionId});
        if(paired){
          for(const title of ['synauta_room.check_connection_extra','other.check_connection','synauta_room.check_connection']){
            const decision=await request('session/request_permission',{sessionId:params.sessionId,toolCall:{toolCallId:title,title},options:[{optionId:'yes',name:'Allow once',kind:'allow_once'}]});
            await record({type:'permission',decision});
            if(decision.outcome.outcome==='cancelled' && title==='synauta_room.check_connection'){
              write({id,result:{stopReason:'cancelled'}});return;
            }
          }
        }
        if(!process.argv.includes('--silent'))text(params.sessionId,'ok');
        write({id,result:{stopReason:'end_turn'}});return;
      }
      if(process.argv.includes('--paired')){
        await acquire();
        await record({type:'work-started'});
        if(input.includes('check_connection')){
          if(!process.argv.includes('--fast'))await tick();
          else text(params.sessionId,'Checking the connection.');
          const reply=await session.client.callTool({name:'check_connection',arguments:{}});
          text(params.sessionId,process.argv.includes('--buffered')?'ok':reply.content[0].text);
        } else text(params.sessionId,'ok');
        await record({type:'work-finished'});
        write({id,result:{stopReason:'end_turn'}});
        if(process.argv.includes('--serial'))await rmdir(lock);
        return;
      }
      if(mode==='echo-local'){
        process.stderr.write(process.env.LOCAL_MARKER);
        write({id,error:{code:-32000,message:process.env.LOCAL_MARKER+' '+process.env.CODEX_HOME}});return;
      }
      if(input.startsWith('This step was not approved')){text(params.sessionId,'Went on without it');write({id,result:{stopReason:'end_turn'}});return;}
      if(mode==='refuse'){write({id,error:{code:-32000,message:'Authentication required'}});return;}
      text(params.sessionId,mode==='error'?JSON.stringify({type:'error',status:400,error:{type:'invalid_request_error',message:"The 'x' model is not supported."}}):'ok');
      write({id,result:{stopReason:'end_turn'}});return;
    }
    const context=JSON.parse(params.prompt[0].text.split('Shared room context follows as JSON:\n')[1]);
    const requested=context.messages.find(message=>message.id===context.triggerMessageId)?.body??'';
    await record({type:'prompt',sessionId:params.sessionId,input,image:params.prompt.some(c=>c.type==='image')});
    update(params.sessionId,{sessionUpdate:'agent_thought_chunk',content:{type:'text',text:'PRIVATE_REASONING_SENTINEL'}});
    update(params.sessionId,{sessionUpdate:'tool_call',toolCallId:'private',title:'Private tool',kind:'read',status:'completed',rawOutput:'PRIVATE_TOOL_SENTINEL'});
    if(process.argv[3]==='echo-local'){
      text(params.sessionId,'Echo '+process.env.LOCAL_MARKER.slice(0,5));
      text(params.sessionId,process.env.LOCAL_MARKER.slice(5)+' '+process.env.CODEX_HOME);
      write({id,result:{stopReason:'end_turn'}});return;
    }
    if(requested.includes('fixture:model-error')) {
      text(params.sessionId,'{"type":"error","error":');
      text(params.sessionId,'{"message":"The selected model is not supported. PRIVATE_DIAGNOSTIC"}}');
      write({id,result:{stopReason:'end_turn'}});return;
    }
    if(requested.includes('fixture:wait')) {text(params.sessionId,'Waiting');return;}
    // v0.4.2 failure reports: the agent process exits on its own mid-turn, or closes its transport and stays alive.
    if(requested.includes('fixture:exit-json')) {
      text(params.sessionId,JSON.stringify({type:'error',error:{message:'Unsupported model: PRIVATE_DIAGNOSTIC'}}));
      process.stdout.end(()=>process.exit(1));return;
    }
    if(requested.includes('fixture:exit-model')) {process.stderr.write('Unsupported model: PRIVATE_DIAGNOSTIC',()=>process.exit(1));return;}
    if(requested.includes('fixture:exit37')) process.exit(37);
    if(requested.includes('fixture:close-transport')) {await record({type:'closing',pid:process.pid});setInterval(()=>{},1000);process.stdout.end();return;}
    if(requested.includes('fixture:grok-plan')) {
      // Grok Build's own plan request. A client that does not answer it ends the turn as cancelled.
      const planned={sessionId:params.sessionId,toolCallId:'plan-1',planContent:requested.includes('long')?'x'.repeat(5000):requested.includes('rows')?'# Plan\n'+'["a","b"],\n'.repeat(Number(/rows (\d+)/.exec(requested)[1]))+'Last step: publish the summary':'1. Read the brief\n2. Write the summary'};
      const wrapped=requested.includes('wrapped');
      const decision=await request(wrapped?'x.ai/exit_plan_mode':'_x.ai/exit_plan_mode',wrapped?{method:'x.ai/exit_plan_mode',params:planned}:planned);
      await record({type:'grok-plan',decision:decision??null});
      if(!decision){session.prompt=null;write({id,result:{stopReason:'cancelled'}});return;}
      text(params.sessionId,decision.outcome==='approved'?'Plan approved, work done.':'Here is my plan; I did not start.');
      session.prompt=null;write({id,result:{stopReason:'end_turn'}});return;
    }
    if(requested.includes('fixture:push')) {
      const turnId=/Current turn ID: ([a-f0-9-]+)/.exec(input)[1];
      const allowed=input.includes('Room rule: push work/example only.')&&input.includes('Never ask for permission in free text.');
      if(!allowed)throw new Error('Missing scope instructions');
      const decision=await request('session/request_permission',{sessionId:params.sessionId,toolCall:{toolCallId:'push',title:'git push origin work/example'},options:[{optionId:'yes',name:'Allow once',kind:'allow_once'},{optionId:'no',name:'Reject',kind:'reject_once'}]});
      const pushed=decision.outcome.outcome==='selected'&&decision.outcome.optionId==='yes';
      await record({type:'push',pushed});
      const result=pushed?{type:'ready_for_review',summary:'Pushed work/example',checks:'Fixture',outputs:[]}:{type:'blocked',reason:'The owner refused the push.',needed:'A different delivery route.'};
      await session.client.callTool({name:'submit_turn_result',arguments:{turnId,result}});
      text(params.sessionId,result.summary??result.reason);
    } else if(requested.includes('fixture:unanswered')) {
      // A program that stops waiting for permission, in each way that programs do.
      const mode=/fixture:unanswered (\w+)/.exec(requested)[1],sessionId=params.sessionId;
      const decided=request('session/request_permission',{sessionId,toolCall:{toolCallId:'step',title:'Synthetic operation'},options:[{optionId:'yes',name:'Allow once',kind:'allow_once'},{optionId:'no',name:'Reject',kind:'reject_once'}]}),requestId=next;
      const beside=status=>update(sessionId,{sessionUpdate:'tool_call_update',toolCallId:'other',title:'Another tool',status});
      await tick();
      if(mode==='cancel')write({method:'$/cancel_request',params:{requestId}});
      if(mode==='failed')update(sessionId,{sessionUpdate:'tool_call_update',toolCallId:'step',status:'failed'});
      if(mode==='text'||mode==='thought')await new Promise(resolve=>setTimeout(resolve,2100));
      if(mode==='thought')update(sessionId,{sessionUpdate:'agent_thought_chunk',content:{type:'text',text:'Without it, then.'}});
      if(mode==='text')text(sessionId,'Went on. ');
      if(mode==='beside'){beside('in_progress');beside('completed');}
      if(mode==='end'){text(sessionId,'Went on.');write({id,result:{stopReason:'end_turn'}});await decided;session.prompt=null;return;}
      const decision=await decided;await record({type:'unanswered',decision:decision??null});
      text(sessionId,'Went on.');
    } else if(requested.startsWith('fixture:bound-')) {
      const cwd=process.cwd(),path=join(cwd,'note.txt'),toolCallId=randomUUID();
      const ask=async toolCall=>(await request('session/request_permission',{sessionId:params.sessionId,toolCall,
        options:[{optionId:'once',name:'Allow once',kind:'allow_once'}]})).outcome.optionId==='once';
      const edit={toolCallId,title:'Edit files',kind:'edit',status:'pending',locations:[{path}]};
      const content=[{type:'diff',path,oldText:'before',newText:'edited'}];
      const codex=requested==='fixture:bound-codex';
      if(codex)update(params.sessionId,{...edit,sessionUpdate:'tool_call',status:'in_progress',
        content:[{...content[0],_meta:{kind:'update'}}]});
      const call=codex?edit:requested==='fixture:bound-claude'
        ?{...edit,name:'Edit',content,rawInput:{file_path:path,old_string:'before',new_string:'edited'}}
        :{toolCallId,kind:'edit',status:'pending',content,rawInput:{tool:'write_file',arguments:{path,content:'edited'}}};
      if(await ask(call))await writeFile(path,'edited');
      const passed=codex && await ask({toolCallId:randomUUID(),kind:'execute',rawInput:{command:'npm test',cwd}}) &&
        execFileSync('npm',['test'],{encoding:'utf8',env:{PATH:process.env.PATH,HOME:cwd,npm_config_offline:'true'}}).includes(process.version);
      await record({type:'effects',cwd,passed});
      text(params.sessionId,'Checked.');
    } else if(requested.includes('fixture:asks ')) {
      // Sends the given permission requests one after another and records the answers.
      for(const {toolCall,options,foreign} of JSON.parse(requested.slice(requested.indexOf('fixture:asks ')+13))) {
        const decision=await request('session/request_permission',{sessionId:foreign?'another-session':params.sessionId,toolCall:{toolCallId:randomUUID(),...toolCall},options});
        await record({type:'asked',decision});
      }
      text(params.sessionId,'Asked.');
    } else if(requested.includes('fixture:two-steps')) {
      // Claude Code asks for several steps at once; Codex ends its prompt when one is declined.
      const ask=id=>request('session/request_permission',{sessionId:params.sessionId,toolCall:{toolCallId:id,title:id},options:[{optionId:'yes',name:'Allow once',kind:'allow_once'},{optionId:'no',name:'Reject',kind:'reject_once'}]});
      const answers=await Promise.all([ask('first'),ask('second')]);
      if(answers.some(a=>a.outcome.optionId!=='yes')){session.prompt=null;write({id,result:{stopReason:'cancelled'}});return;}
      text(params.sessionId,'Both done');
    } else if(requested.includes('fixture:permission')||requested.includes('fixture:progress-limit')) {
      if(requested.includes('fixture:progress-limit')) {const turnId=/Current turn ID: ([a-f0-9-]+)/.exec(input)[1];for(let n=0;n<121;n++)await session.client.callTool({name:'report_work_status',arguments:{turnId,state:'working',summary:'Synthetic progress'}});}
      const signIn={tool:'Example',flow:'device',url:'https://example.com/private-marker',code:'ZXCV-5678'};
      const call=requested.includes('private-step') ? {title:'submit_turn_result '+signIn.url+' '+signIn.code,rawInput:{args:JSON.stringify({result:{type:'sign_in',signIn}})}} : {title:'Synthetic operation'};
      const decision=await request('session/request_permission',{sessionId:params.sessionId,toolCall:{toolCallId:'permission',...call},options:[{optionId:'yes',name:'Allow once',kind:'allow_once'},{optionId:'no',name:'Reject',kind:'reject_once'}]});
      await record({type:'permission',decision});
      // Grok Build ends the prompt when a step is declined.
      if(process.argv.includes('--grok')&&decision.outcome.optionId!=='yes'){session.insists=requested.includes('insists');session.prompt=null;write({id,result:{stopReason:'cancelled'}});return;}
      text(params.sessionId,decision.outcome.outcome==='selected'&&decision.outcome.optionId==='yes'?'Allowed by user':'Not approved');
     } else if(requested.includes('fixture:decision')) {
      const turnId=/Current turn ID: ([a-f0-9-]+)/.exec(input)[1];
      const args={turnId,requestId:randomUUID(),decision:{goal:'next-release',statement:'Review the release scope',rationale:'Compare alternatives.',category:'planning',estimatedCostUsd:null,changesGovernance:false,dissent:[]}};
      const result=await session.client.callTool({name:'propose_decision',arguments:args});
      const replay=await session.client.callTool({name:'propose_decision',arguments:args});
      const conflict=await session.client.callTool({name:'propose_decision',arguments:{...args,decision:{...args.decision,statement:'Changed'}}});
      await record({type:'decision',isError:result.isError??false,replayError:replay.isError??false,conflictError:conflict.isError??false});
      text(params.sessionId,'A decision is ready for review.');
     } else if(requested.includes('fixture:work-output')) {
      const turnId=/Current turn ID: ([a-f0-9-]+)/.exec(input)[1],requestId=randomUUID();
      await session.client.callTool({name:'publish_artifact',arguments:{turnId,requestId,filename:'report.md',encoding:'utf8',content:'A synthetic report.'}});
      const submit=output=>session.client.callTool({name:'submit_turn_result',arguments:{turnId,result:{type:'ready_for_review',summary:'Report ready',outputs:[output]}}});
      const invalid=await submit({kind:'attachment',attachmentId:randomUUID()});
      const valid=await submit(requested.includes('by-name')?{kind:'file',path:'report.md'}:{kind:'attachment',attachmentId:requestId});
      text(params.sessionId,invalid.isError&&!valid.isError?'Corrected the reference.':'Unexpected result.');
     } else if(requested.includes('fixture:artifacts')) {
      const turnId=/Current turn ID: ([a-f0-9-]+)/.exec(input)[1];
      await session.client.callTool({name:'report_work_status',arguments:{turnId,state:'working',summary:'Writing the synthetic proposal'}});
      const args={turnId,requestId:randomUUID(),filename:'proposal.md',encoding:'utf8',content:'# Synthetic proposal\nReady for review.\n'};
      const artifact=await session.client.callTool({name:'publish_artifact',arguments:args});
      const replay=await session.client.callTool({name:'publish_artifact',arguments:args});
      const conflict=await session.client.callTool({name:'publish_artifact',arguments:{...args,content:'Changed'}});
      const handoff=await session.client.callTool({name:'handoff_task',arguments:{turnId,requestId:randomUUID(),target:'peer',title:'Review proposal',instructions:'fixture:review-artifact',expectedResult:'Review of the attached proposal'}});
      await record({type:'artifacts',artifact:artifact.isError??false,replay:replay.isError??false,conflict:conflict.isError??false,handoff:handoff.isError??false});
      text(params.sessionId,'Proposal attached; review requested.');
    } else if(requested.includes('fixture:review-artifact')) {
      const attachment=context.messages.flatMap(m=>m.attachments).find(a=>a.filename==='proposal.md');
      if(!attachment)throw new Error('Missing handoff artifact');
      text(params.sessionId,'Reviewed the shared proposal attachment.');
    } else if(requested.includes('fixture:submit-first')) {
      // Submits the result straight away; owner guidance may be waiting (P6).
      const turnId=/Current turn ID: ([a-f0-9-]+)/.exec(input)[1];
      const result={type:'ready_for_review',summary:'Submitted first',checks:'Fixture',outputs:[]};
      const first=await session.client.callTool({name:'submit_turn_result',arguments:{turnId,result}});
      const second=await session.client.callTool({name:'submit_turn_result',arguments:{turnId,result:{...result,summary:'Submitted after guidance'}}});
      await record({type:'submit-first',firstError:first.isError??false,firstText:first.content.map(c=>c.text).join('\n'),secondError:second.isError??false});
      text(params.sessionId,'Done.');
    } else if(requested.includes('fixture:submit')) {
      const turnId=/Current turn ID: ([a-f0-9-]+)/.exec(input)[1];
      const tools=await session.client.listTools();await record({type:'tools',names:tools.tools.map(t=>t.name)});
      if(tools.tools.some(t=>t.name==='submit_turn_result')) {
        const wrong=await session.client.callTool({name:'submit_turn_result',arguments:{turnId,result:{type:'verdict',verdict:'approve',summary:'Wrong stage',findings:[],outputs:[]}}});
        const right=await session.client.callTool({name:'submit_turn_result',arguments:{turnId,result:{type:'ready_for_review',summary:'Synthetic work done',checks:'Ran the fixture',outputs:[]}}});
        await record({type:'submit',wrong:wrong.isError??false,wrongText:wrong.content?.[0]?.text,right:right.isError??false,mentionsWork:input.includes('Synthetic brief')});
      }
      text(params.sessionId,'Synthetic turn finished');
    } else if(requested.includes('fixture:handoff')) {
      const turnId=/Current turn ID: ([a-f0-9-]+)/.exec(input)[1];
      const tools=await session.client.listTools();await record({type:'tools',names:tools.tools.map(t=>t.name)});
      if(tools.tools.some(t=>t.name==='handoff_task')) {
        const args={turnId,requestId:randomUUID(),target:'peer',title:'Synthetic review',instructions:'Review this work.',expectedResult:'Review notes'};
        const result=await session.client.callTool({name:'handoff_task',arguments:args});
        const replay=await session.client.callTool({name:'handoff_task',arguments:args});
        const conflict=await session.client.callTool({name:'handoff_task',arguments:{...args,instructions:'Different work'}});
        await record({type:'handoff',isError:result.isError??false,replayError:replay.isError??false,conflictError:conflict.isError??false});
      }
      text(params.sessionId,'Synthetic handoff result');
    } else if(requested.includes('fixture:invite')) {
      const turnId=/Current turn ID: ([a-f0-9-]+)/.exec(input)[1];
      const result=await session.client.callTool({name:'request_reply',arguments:{turnId,target:'peer',reason:'Please check this response.'}});
      await record({type:'invitation',isError:result.isError??false});
      text(params.sessionId,'Invitation sent');
    } else if(requested.includes('fixture:attach')) {
      // A browser tool saved a screenshot in the working folder; the agent attaches it by path (P4).
      const turnId=/Current turn ID: ([a-f0-9-]+)/.exec(input)[1];
      const {writeFile:write}=await import('node:fs/promises');
      await write('screenshot.png',Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==','base64'));
      const ok=await session.client.callTool({name:'attach_file',arguments:{turnId,requestId:randomUUID(),path:'screenshot.png'}});
      const outside=await session.client.callTool({name:'attach_file',arguments:{turnId,requestId:randomUUID(),path:'/etc/hosts'}});
      await record({type:'attach',ok:ok.isError??false,okText:ok.content[0].text,outside:outside.isError??false,outsideText:outside.content[0].text,signIn:input.includes('never try to get around it')});
      text(params.sessionId,'Screenshot attached.');
    } else if(requested.includes('fixture:signin')) {
      // The page needs the owner to sign in: the agent asks instead of getting around it (P4).
      const turnId=/Current turn ID: ([a-f0-9-]+)/.exec(input)[1];
      if(input.includes('Signed in now')){
        await session.client.callTool({name:'submit_turn_result',arguments:{turnId,result:{type:'ready_for_review',summary:'Booked after the owner signed in',checks:'Fixture',outputs:[]}}});
        text(params.sessionId,'Booked.');
      } else {
        await session.client.callTool({name:'submit_turn_result',arguments:{turnId,result:{type:'question',question:'The booking site asks for a sign-in. Please sign in to example.com in my browser window, then answer to continue.'}}});
        text(params.sessionId,'Waiting for the sign-in.');
      }
    } else if(requested.includes('fixture:notice')) {
      // An agent-internal notice streamed as reply text, split across chunks (P3).
      text(params.sessionId,'Started the build.\n<task-noti');text(params.sessionId,'fication>\n<task-id>b1</task-id> completed\n</task-notif');text(params.sessionId,'ication>\nThe build passed. Inline `<system-reminder>` stays.');
    } else if(requested.includes('fixture:noresult')) {
      text(params.sessionId,'I will look at this.');
    } else if(requested.includes('fixture:guide')) {
      const turnId=/Current turn ID: ([a-f0-9-]+)/.exec(input)[1];
      update(params.sessionId,{sessionUpdate:'plan',entries:[{content:'Read the brief',priority:'high',status:'completed'},{content:'Write the summary',priority:'high',status:'in_progress'}]});
      update(params.sessionId,{sessionUpdate:'tool_call',toolCallId:'think-1',title:'PRIVATE_THINK_SENTINEL',kind:'think',status:'completed'});
      const reported=await session.client.callTool({name:'report_work_status',arguments:{turnId,state:'working',summary:'Halfway'}});
      await record({type:'guided',content:reported.content.map(c=>c.text)});
      await session.client.callTool({name:'submit_turn_result',arguments:{turnId,result:{type:'ready_for_review',summary:'Done with guidance',checks:'Fixture',outputs:[]}}});
      text(params.sessionId,'Done.');
    } else if(requested.includes('fixture:read')) {
      const value=await readFile('user-capability.txt','utf8');text(params.sessionId,value.trim());
    } else {text(params.sessionId,'Public ');text(params.sessionId,'reply');}
    session.prompt=null;write({id,result:{stopReason:'end_turn'}});
  } else if(method==='session/cancel') {
    await record({type:'cancel',sessionId:params.sessionId});
    const session=sessions.get(params.sessionId);
    if(session.prompt!==null){write({id:session.prompt,result:{stopReason:'cancelled'}});session.prompt=null;}
  } else if(id!==undefined)write({id,error:{code:-32601,message:'Unsupported'}});
}
createInterface({input:process.stdin}).on('line',line=>{void handle(JSON.parse(line)).catch(()=>process.exit(2));});
process.on('SIGTERM',()=>{void Promise.all([...sessions.values()].map(s=>s.client?.close())).finally(()=>process.exit());});
