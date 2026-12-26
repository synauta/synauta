// SPDX-License-Identifier: AGPL-3.0-only
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parallelAdvice, recordAdvice} from '../dist/advice-checks.js';
import {checkSetup, checkWaits, quoteArgument} from '../dist/setup.js';
import {runAcp} from '../dist/main.js';
import type {AgentConfig} from '../dist/config.js';

let root:string, agent:AgentConfig;
beforeEach(async()=>{
  root = await mkdtemp(join(tmpdir(),'synauta-waits-'));
  const command = join(root,'hermes');
  agent = {instanceId:randomUUID(), setup:{kind:'hermes',name:'studio-hermes',memory:'profile'},
    command,cwd:root,args:['--profile','studio','acp'],env:{HERMES_HOME:root}};
  const fixture = fileURLToPath(new URL('./fixture.mjs', import.meta.url));
  await writeFile(command, `#!/bin/sh
[ "$HERMES_HOME" = "${root}" ] || exit 1
case "$*" in
  "--profile studio config get approvals.timeout") cat "$HERMES_HOME/wait";;
  "--profile studio config set approvals.timeout 7200") echo 7200 > "$HERMES_HOME/wait";;
  "--profile studio acp") exec ${quoteArgument(process.execPath)} ${quoteArgument(fixture)} ${quoteArgument(join(root,'events'))} --paired;;
  *) exit 64;;
esac
`,{mode:0o700});
  await writeFile(join(root,'wait'),'300');
});
afterEach(async()=>{vi.restoreAllMocks();await rm(root,{recursive:true,force:true});});

it.each(['','no','y','yes'])('only raises the selected profile on explicit yes (%j)',async answer=>{
  const other = join(root,'other');
  await writeFile(other,'unchanged');
  const confirm = vi.fn(async()=>answer);
  const print = vi.fn();
  const waits = await checkWaits([agent],confirm,print);
  expect(print).toHaveBeenCalledWith(expect.stringContaining('300s, shorter than the default work turn of 7200s'));
  expect(confirm).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('studio-hermes from 300s to 7200s'));
  expect(waits.get(agent.instanceId)).toBe(answer==='yes'?7200:300);
  expect((await readFile(join(root,'wait'),'utf8')).trim()).toBe(answer==='yes'?'7200':'300');
  expect(await readFile(other,'utf8')).toBe('unchanged');
});

it.each([['7200','equal to'],['9000','longer than'],['invalid','unknown'],['0','unknown']])(
  'does not offer to write for %s',async(value,comparison)=>{
    await writeFile(join(root,'wait'),value);
    const confirm = vi.fn(async()=> 'yes'), print = vi.fn();
    await checkWaits([agent],confirm,print);
    expect(print).toHaveBeenCalledWith(expect.stringContaining(comparison));
    expect(confirm).not.toHaveBeenCalled();
    expect(await readFile(join(root,'wait'),'utf8')).toBe(value);
  });

it('does not overwrite a changed setting and never prints a program diagnostic',async()=>{
  const print = vi.fn();
  await checkWaits([agent],async()=>{await writeFile(join(root,'wait'),'PRIVATE_DIAGNOSTIC');return 'yes';},print);
  expect(await readFile(join(root,'wait'),'utf8')).toBe('PRIVATE_DIAGNOSTIC');
  expect(JSON.stringify(print.mock.calls)).not.toContain('PRIVATE_DIAGNOSTIC');
});

it('reports unknown for programs without a known permission clock, without invoking their commands',async()=>{
  const agents = (['codex','claude','grok','custom'] as const).map(kind=>({...agent,instanceId:randomUUID(),
    setup:{name:'studio-'+kind,kind,memory:'shared' as const}}));
  const print = vi.fn(), confirm = vi.fn(async()=> 'yes');
  const values = await checkWaits(agents,confirm,print);
  expect([...values.values()]).toEqual([null,null,null,null]);
  for (const a of agents) expect(print).toHaveBeenCalledWith(expect.stringContaining(a.setup.name+': permission wait unknown'));
  expect(confirm).not.toHaveBeenCalled();
});

it('shows the same wait in setup and check, records advice and does not prompt a model on plain check',async()=>{
  const file = join(root,'acp.json');
  await writeFile(file,JSON.stringify({connectionFile:'connection.json',agents:[agent]}),{mode:0o600});
  await writeFile(join(root,'connection.json'),JSON.stringify({server:'https://example.invalid',stateDirectory:'state',
    credentialFile:'unused',instances:[{id:agent.instanceId}]}),{mode:0o600});
  const output:string[] = [], diagnostic:string[] = [];
  vi.spyOn(console,'info').mockImplementation(line=>{output.push(String(line));});
  vi.spyOn(console,'error').mockImplementation(line=>{diagnostic.push(String(line));});
  await checkSetup(file);
  expect(output.join(' ')).toContain('read-only advice replied alongside work');
  const events = join(root,'events');
  const before = await readFile(events,'utf8');
  output.length=0;
  await runAcp(file,true);
  expect(JSON.parse(output.join(''))).toMatchObject([{capabilities:{permissionWaitSeconds:300,parallelAdvice:true}}]);
  expect(diagnostic.filter(line=>line.includes('300s, shorter than'))).toHaveLength(2);
  expect(await readFile(join(root,'wait'),'utf8')).toBe('300');
  expect((await readFile(events,'utf8')).slice(before.length).trim().split('\n').map(line=>JSON.parse(line).type)).toEqual(['initialize']);
});

it('does not reuse advice support after a version or profile change',async()=>{
  await recordAdvice(root,agent,'1',true);
  expect(await parallelAdvice(root,agent,'1')).toBe(true);
  expect(await parallelAdvice(root,agent,'2')).toBe(false);
  expect(await parallelAdvice(root,{...agent,args:['acp']},'1')).toBe(false);
});
