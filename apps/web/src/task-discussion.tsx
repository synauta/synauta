// SPDX-License-Identifier: AGPL-3.0-only
import type { Task } from '@synauta/contracts';
import { Markdown } from './markdown.js';
import { AttachmentList } from './attachments.js';

import type { TaskEntry } from './room-entries.js';
export function TaskDiscussion({entry, task, openTask}: {entry:TaskEntry;task:Pick<Task,'state'|'reason'>|undefined;openTask:()=>void}) {
  const replies = entry.messages.filter(message=>message.authorKind==='participant');
  const latest = replies.at(-1);
  return <details className="task-discussion">
    <summary><strong>{entry.title}</strong>{' · '}<span>{task?.state.replaceAll('_',' ') ?? 'Task'} · {replies.length} {replies.length===1?'reply':'replies'}{latest ? ` · Last reply from ${latest.author}` : ''}</span></summary>
    <div className="task-discussion-content"><button onClick={openTask}>Open task details</button>{task?.reason&&<p>{task.reason.replaceAll('_',' ')}</p>}
      {entry.messages.map(message=><article className="task-result" key={message.id} id={`message-${message.seq}`}><header><strong>{message.author}</strong><time dateTime={message.createdAt}>{new Date(message.createdAt).toLocaleString()}</time><span>#{message.seq}</span>{message.late&&<span className="late-badge">Late reply</span>}</header>
        {message.authorKind==='system'&&message.author!=='Approval'?<details><summary>{message.author==='Task'?'Request':'Execution details'}</summary><div className="markdown"><Markdown text={message.body}/></div></details>:<div className="markdown"><Markdown text={message.body}/></div>}
        <AttachmentList files={message.attachments ?? []}/>
      </article>)}
    </div>
  </details>;
}
