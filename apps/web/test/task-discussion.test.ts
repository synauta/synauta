// SPDX-License-Identifier: AGPL-3.0-only
import { expect, it } from 'vitest';
import type { Message } from '@synauta/contracts';
import { roomEntries } from '../src/room-entries.js';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { TaskDiscussion } from '../src/task-discussion.js';

it('keeps interleaved human discussion separate while collecting all replies to one task',()=>{
  const messages=[{id:'1',seq:1,taskId:'a',taskTitle:'Weekly review'},{id:'2',seq:2},{id:'3',seq:3,taskId:'a'},{id:'4',seq:4,taskId:'b',taskTitle:'Other task'},{id:'5',seq:5,taskId:'a'}] as Message[];
  const entries=roomEntries(messages);
  expect(entries.map(e=>e.kind==='task'?e.taskId:e.message.id)).toEqual(['2','b','a']);
  expect(entries[2]).toMatchObject({title:'Weekly review',messages:[messages[0],messages[2],messages[4]]});
});

it('renders late task replies with an explicit warning and safe Markdown',()=>{
  const message={id:'late',roomId:'room',replyTo:null,runId:null,seq:6,taskId:'a',taskTitle:'Cancelled task',authorKind:'participant',author:'reviewer',body:'**Late report**\n\n<script>unsafe()</script>',late:true,attachments:[],createdAt:'2026-12-01T12:00:00Z'} as Message;
  const entry=roomEntries([message])[0]!;if(entry.kind!=='task')throw new Error('Expected task');
  const html=renderToStaticMarkup(createElement(TaskDiscussion,{entry,task:{state:'cancelled',reason:'owner_cancelled'},openTask:()=>{}}));
  expect(html).toContain('Late reply');expect(html).toContain('<strong>Late report</strong>');expect(html).not.toContain('<script>');
});
