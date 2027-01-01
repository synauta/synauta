// SPDX-License-Identifier: AGPL-3.0-only
import type { ReactNode } from 'react';
import type { Message, Task } from '@synauta/contracts';
import { ConnectorUpgrade } from './work-status.js';
import { ActedBy } from './acted-by.js';
import { Markdown } from './markdown.js';
import { AttachmentList } from './attachments.js';

import type { TaskEntry } from './room-entries.js';
export function TaskDiscussion({entry, task, openTask, actions}: {entry:TaskEntry;task:Pick<Task,'state'|'reason'|'upgradeConnector'>|undefined;openTask:()=>void;actions?:(message:Message)=>ReactNode}) {
  const replies = entry.messages.filter(message=>message.authorKind==='participant');
  const latest = replies.at(-1);
  return <details className="task-discussion">
    <summary><strong>{entry.title}</strong>{' · '}<span>{task?.state.replaceAll('_',' ') ?? 'Task'} · {replies.length} {replies.length===1?'reply':'replies'}{latest ? ` · Last reply from ${latest.author}` : ''}</span></summary>
    <div className="task-discussion-content"><button onClick={openTask}>Open task</button>{task?.upgradeConnector?<ConnectorUpgrade name={task.upgradeConnector}/>:task?.reason&&<p>{task.reason.replaceAll('_',' ')}</p>}
      {entry.messages.map(message=><article className="task-result" key={message.id} id={`message-${message.seq}`}><header><strong>{message.actor ? <ActedBy actor={message.actor} lead=""/> : message.author}</strong><time dateTime={message.createdAt}>{new Date(message.createdAt).toLocaleString()}</time><span>#{message.seq}</span>{message.late&&<span className="late-badge">Late reply</span>}{actions?.(message)}</header>
        {message.authorKind==='system'&&message.author!=='Approval'?<details><summary>{message.author==='Task'?'Request':'Execution details'}</summary><div className="markdown"><Markdown text={message.body}/></div></details>:<div className="markdown"><Markdown text={message.body}/></div>}
        {message.authorKind === 'system' && message.destination?.kind === 'approval' && <button onClick={() => {location.hash='approval='+message.destination!.id;}}>Review action</button>}
        <AttachmentList files={message.attachments ?? []}/>
      </article>)}
    </div>
  </details>;
}
