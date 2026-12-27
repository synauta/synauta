// SPDX-License-Identifier: AGPL-3.0-only
// Briefings for the owner (P6). When an agent stops a work item for the owner, it writes
// the briefing itself. When the system stops an item or a plan (a limit, a failure, a lost
// connector, an item that cannot start), or an older connector could not send one, Synauta
// builds a briefing here from what it knows. Built-in text exists for English and
// Simplified Chinese; other languages get English, marked as a fallback. Agent text (reasons,
// questions, findings) is not translated: it stays in the technical detail below the briefing.
import { named, StoredBriefing, briefingHeadings, builtInBriefingLanguage, renderedBriefingLanguage, type Briefing } from '@synauta/contracts';
import type { z } from '@hono/zod-openapi';
import { plainFailureSentence } from './failure-reports.js';

export type StoredBriefingValue = z.infer<typeof StoredBriefing>;
type Parts = z.infer<typeof Briefing>;
type Lang = 'en' | 'zh';
type Role = 'maker' | 'reviewer' | 'planner' | 'lead';

/** Why the system made a briefing, with the facts it is built from. */
export type SystemStop =
  | {reason: 'limit'; limit: 'rounds' | 'turns' | 'time' | 'cost'; value: string; duringTurn?: boolean}
  /** report: the connector's last failure report (v0.4.2); undefined when not looked up. */
  | {reason: 'turn_failed'; code: string; role: Role; report?: {code: string; reason: string} | null}
  | {reason: 'cannot_start'; code: string; role: Role}
  | {reason: 'approval_pending'}
  /** The agent stopped because steps needed permission and nobody answered in time. */
  | {reason: 'missed_steps'; count: number}
  | {reason: 'legacy_connector'; result: 'plan' | 'question' | 'blocked' | 'approve' | 'reviews_in' | 'finished' | 'repeated_finding'}
  | {reason: 'plan_item_ended'; item: string; state: 'stopped' | 'failed'}
  | {reason: 'plan_item_cannot_start'; item: string; number: number; code: string}
  /** `by`: the assistant that paused it for the owner (v0.4.4). */
  | {reason: 'plan_paused'; by?: string | undefined}
  /** The plan's allowance across its items is used up (P5). */
  | {reason: 'plan_limit'; limit: 'time' | 'cost'; value: string}
  /** A milestone item was accepted: the owner tries the result (P10). */
  | {reason: 'plan_milestone'; item: string; tryout: string; next: string[]}
  /** The plan's lead asks what only the owner can decide (P10). */
  | {reason: 'plan_lead_ask'; question: string; options: string[]; recommendation: string}
  /** The plan's lead cannot take a turn, so the plan waits rather than go on without it (P10). */
  | {reason: 'plan_lead_cannot_start'; code: string}
  /** Nothing can start: items ended without being accepted, and the items that depend on them wait. */
  | {reason: 'plan_blocked'; ended: {title: string; state: string}[]; blocked: string[]; circle?: boolean}
  /** Where a plan stands, when nothing else waits for the owner. */
  | {reason: 'plan_status'; state: string; accepted: string[]; running: string[]; blocked: string[]; next: string[]; left: number; unselectedParts: string[];
    /** P2: whether every selected item is completed, and the started items that ended unmet. */
    complete?: boolean; unmet?: string[]};

/** Built-in text for a language tag; see builtInBriefingLanguage. */
export const builtInLanguage = builtInBriefingLanguage;

/** Codes that mean the agent holding the role cannot take the turn in this room. */
const UNAVAILABLE = ['work_role_unavailable', 'task_target_unavailable'];

type Failure = 'no_result' | 'time' | 'connector' | 'cancelled' | 'other';
/** Groups a turn's end code into what it means for the owner. */
export function failureKind(code: string): Failure {
  if (code === 'no_result') return 'no_result';
  if (['run_timeout', 'chain_duration_limit', 'task_family_duration_limit', 'work_time_limit'].includes(code)) return 'time';
  if (['connection_lost', 'lease_expired', 'runner_stopped', 'runner_cancelled', 'runner_upgrade_required', 'runner_offline', 'runner_revoked'].includes(code)) return 'connector';
  if (['cancelled', 'owner_stopped', 'server_cancelled', 'limits_tightened'].includes(code)) return 'cancelled';
  return 'other';
}

/** What the connector last reported, for a failed turn: always for connector failures, else only when it reported something. */
function reported(stop: {code: string; report?: {code: string; reason: string} | null}, lang: 'en' | 'zh'): string {
  if (stop.report === undefined || (!stop.report && failureKind(stop.code) !== 'connector')) return '';
  return ' ' + plainFailureSentence(stop.report, lang);
}

/** A name of work in a sentence: its code stands before the quotation marks. */
export function quoted(name: string) {
  const code = /^([A-Z][A-Z0-9]{1,4}-P?\d+) (.+)$/s.exec(name);
  return code ? named(code[1], code[2]!) : named(null, name);
}

const EN = {
  role: (r: Role) => r === 'maker' ? 'the maker' : r === 'planner' ? 'the planner' : r === 'lead' ? 'the lead' : 'the reviewer',
  limit: {rounds: 'round limit', turns: 'turn limit', time: 'execution time allowance', cost: 'cost allowance'},
  failure: {
    no_result: 'The agent ended its turn without a complete result. A result that stops for you needs a briefing, so a result without one is not accepted.',
    time: 'The turn ran out of time before the agent finished.',
    connector: 'The connection to the agent\'s computer was lost or stopped during the turn. The agent may have done part of the work.',
    cancelled: 'The turn was cancelled before it finished.',
    other: 'The turn ended without a result.',
  } satisfies Record<Failure, string>,
  legacy: {
    plan: 'The maker proposed a plan. It is shown below under technical detail.',
    question: 'The agent asked you a question. It is shown below under technical detail.',
    blocked: 'The agent cannot continue and says what it needs. This is shown below under technical detail.',
    approve: 'The reviewer approved the work. The review is shown below under technical detail.',
    reviews_in: 'All reviews are in. They are shown below under technical detail.',
    finished: 'The maker carried out the finish instruction. The report is shown below under technical detail.',
    repeated_finding: 'The reviewer raised the same finding in two rounds in a row. The review is shown below under technical detail.',
  },
};

/** A planner's sentence without its full stop, to go inside another one. */
const unstopped = (text: string) => text.replace(/[.。\s]+$/, '');
function en(stop: SystemStop, title: string): Parts {
  switch (stop.reason) {
    case 'limit': return {
      done: `Work on ${quoted(title)} stopped because its ${EN.limit[stop.limit]} (${stop.value}) is ${stop.duringTurn ? 'used up during a turn' : 'reached'}. What was done so far is kept.`,
      problems: stop.duringTurn ? 'The last turn was cut off, so its work may be incomplete and was not reviewed.' : 'Nothing is lost, but the remaining steps have not run and were not checked.',
      decision: 'Choose one: extend the limits to continue, accept the work as it is, or stop it.',
      next: 'If you extend, the next step starts at once. If you accept or stop, the work item ends.',
    };
    case 'turn_failed': return {
      done: `A turn of ${EN.role(stop.role)} on ${quoted(title)} did not finish. ${stop.report && stop.report.code === stop.code ? stop.report.reason + '.' : EN.failure[failureKind(stop.code)]}`,
      problems: `Nothing from this turn was reviewed. Technical reason: ${stop.code}.${reported(stop, 'en')}`,
      decision: stop.code === 'room_tools_start_failed' ? 'Check Node.js and MCP on the agent computer and restart the connector before running this turn again.'
        : stop.code === 'unsupported_model' ? 'Select a supported model or reassign this role, then run the turn again.'
        : failureKind(stop.code) === 'connector'
        ? 'Check that the agent\'s connector is running, then run the turn again. You can also give the role to another agent, or stop the work.'
        : 'Choose one: run the turn again, give the role to another agent, accept the work as it is, or stop it.',
      next: 'If you run it again, the same step starts over with the same instructions and your note.',
    };
    case 'cannot_start': return {
      done: `The next turn of ${quoted(title)} could not start, because ${stop.code === 'work_connector_update_required' ? `the connector of ${EN.role(stop.role)} must be updated` : UNAVAILABLE.includes(stop.code) ? `${EN.role(stop.role)} is no longer available in this room` : `of an error (${stop.code})`}.`,
      problems: 'No work was done in this step.',
      decision: stop.code === 'finish_no_source' ? 'The accepted work names no branch at a known commit to integrate. Send it back so the maker hands in the branch with its full commit, or stop the work.' : 'Reconnect or update the agent, or give the role to another agent, then answer to try again. You can also stop the work.',
      next: 'When you answer, the step starts again.',
    };
    case 'missed_steps': return {
      done: `The agent working on ${quoted(title)} stopped, because it needed your permission for ${stop.count === 1 ? 'a step' : `${stop.count} steps`} and nobody answered in time. What it did before is kept.`,
      problems: `${stop.count === 1 ? 'The step was' : 'The steps were'} not done. You did not refuse ${stop.count === 1 ? 'it' : 'them'}, even if the agent's own report below says so.`,
      decision: 'Choose one: have the agent ask you again, do not allow it, or stop the work.',
      next: 'If it asks again, you see the step and allow or deny it. If you do not allow it, the agent looks for another way or says that it cannot go on.',
    };
    case 'approval_pending': return {
      done: `An agent working on ${quoted(title)} asked for your approval before an action.`,
      problems: 'The turn is waiting and does nothing until you answer.',
      decision: 'Approve or reject the action in the Inbox.',
      next: 'The turn continues after your answer.',
    };
    case 'legacy_connector': return {
      done: `${EN.legacy[stop.result]} This summary was made by Synauta: the agent's connector is older and cannot send a briefing.`,
      problems: 'Synauta cannot say what was or was not checked. Read the technical detail below. Update the agent\'s connector to get briefings from it.',
      decision: stop.result === 'plan' ? 'Approve the plan, or send it back with a note.'
        : stop.result === 'question' ? 'Answer the question.'
          : stop.result === 'blocked' ? 'Give the agent what it needs and answer, accept the work as it is, or stop it.'
            : stop.result === 'finished' ? 'Nothing is needed. Check the result if you want to.'
              : stop.result === 'repeated_finding' ? 'Give guidance to continue, accept the work as it is, or stop it.'
                : 'Accept the work, send it back with a note, or stop it.',
      next: stop.result === 'finished' ? 'The work item is complete.' : 'The work continues or ends according to your choice.',
    };
    case 'plan_item_ended': return {
      done: `The plan's item ${quoted(stop.item)} ended as ${stop.state === 'stopped' ? 'stopped' : 'failed'}, so the plan paused. No further items start.`,
      problems: 'The ended item\'s result was not accepted. Later items may depend on it.',
      decision: 'Resume the plan to continue with the next selected item, or stop the plan.',
      next: 'If you resume, the next selected item starts. If you stop, nothing else starts.',
    };
    case 'plan_lead_cannot_start': return {
      done: `The plan's lead could not take a turn (${stop.code}), so the plan paused rather than go on without it.`,
      problems: 'Accepted work is not integrated yet. The lead\'s agent may be missing, disabled or need an update.',
      decision: 'Check the lead\'s agent, then resume the plan. Or choose another lead, or none, on the plan page.',
      next: 'When you resume, the lead is called again.',
    };
    case 'plan_item_cannot_start': return {
      done: `${quoted(stop.item)} could not start (${stop.code}), so the plan paused.`,
      problems: 'No work was done on this item. An agent may be missing, disabled or need an update.',
      decision: 'Check the item\'s roles and agents, then resume the plan. You can also stop the plan.',
      next: 'When you resume, the item is tried again.',
    };
    case 'plan_milestone': return {
      done: `${quoted(stop.item)} is accepted and it is a milestone of the plan, so the plan paused for you to try the result.`,
      problems: 'None reported. Trying it is how you find what the reviews did not.',
      decision: `Try this: ${unstopped(stop.tryout)}. Then continue the plan, or ask for changes with a note.`,
      next: stop.next.length ? `If you continue, next: ${list(stop.next.map(quoted), 'en')}.` : 'If you continue, the plan ends when its running items end.',
    };
    case 'plan_lead_ask': return {
      done: 'The plan\'s lead paused the plan for a decision only you can make. Running items go on.',
      problems: stop.question,
      decision: `Choose: ${list(stop.options.map(o => `"${o}"`), 'en')}, or answer in your own words. The lead recommends: ${stop.recommendation}`,
      next: 'The plan continues and the lead goes on with your answer.',
    };
    case 'plan_limit': return {
      done: `The plan used up its ${stop.limit === 'time' ? 'execution time allowance' : 'cost limit for metered agents'} (${stop.value}), so it paused. What was done so far is kept.`,
      problems: 'Turns that were running finish; no further turn or item starts until the allowance is extended.',
      decision: 'Choose one: extend the plan\'s allowance to continue, or stop the plan.',
      next: 'If you extend, the turns that waited start at once and the plan goes on.',
    };
    case 'plan_paused': return {
      done: `${stop.by ? `Your assistant "${stop.by}"` : 'You'} paused the plan. The current item continues; no further items start.`,
      problems: 'None.',
      decision: 'Resume the plan when you want the next item to start, or stop it.',
      next: 'When you resume, the next selected item starts after the current one is accepted.',
    };
    case 'plan_blocked': return {
      done: stop.ended.length ? `${list(stop.ended.map(e => `${quoted(e.title)} ended as ${e.state}`), 'en')}, so the items that depend on ${stop.ended.length === 1 ? 'it' : 'them'} cannot start. Nothing else can run now, so the plan paused.${stop.circle ? ' Some items also wait for each other in a circle.' : ''}`
        : 'Selected items wait for each other in a circle, through their dependencies and the plan\'s order, so none can start. The plan paused.',
      problems: `Waiting: ${list(stop.blocked.map(quoted), 'en')}. The ended work was not accepted.`,
      decision: stop.ended.length ? 'Resume to let the waiting items go on without the ended work, change their dependencies first, or stop the plan.' : 'Change the dependencies or order of the waiting items, or unselect one, then resume. You can also stop the plan.',
      next: 'If you resume, the waiting items start in order. If you stop, nothing else starts.',
    };
    case 'plan_status': if (stop.state === 'completed') return {
      done: `The owner accepted the plan: every selected item is completed (${list(stop.accepted.map(quoted), 'en')}).`,
      problems: 'None reported.', decision: stop.left ? `${stop.left} proposed item${stop.left === 1 ? ' is' : 's are'} not selected. Select ${stop.left === 1 ? 'it' : 'them'} to reopen the plan.` : 'Nothing.', next: 'The plan is completed.',
    };
    if (stop.state === 'done') return {
      done: `All selected items have ended. ${stop.accepted.length ? `Accepted: ${list(stop.accepted.map(quoted), 'en')}.` : 'None was accepted.'}`,
      problems: stop.unmet?.length ? `Ended unmet: ${list(stop.unmet.map(quoted), 'en')}. The plan cannot complete with them.` : 'None: every selected item is completed.',
      decision: stop.complete ? 'Accept the plan to complete it, or select more items first.' : 'Add and select items for the work left, or stop the plan.',
      next: stop.complete ? 'Once you accept it, the plan is completed.' : 'The plan stays open until its selected items are completed and you accept it.',
    };
    return {
      done: stop.accepted.length ? `Accepted: ${list(stop.accepted.map(quoted), 'en')}.` : 'No item has been accepted yet.',
      problems: stop.blocked.length ? `Blocked: ${list(stop.blocked.map(quoted), 'en')}. They wait for an item that ended without being accepted.` : 'Nothing is blocked.',
      decision: stop.blocked.length ? 'Decide whether the blocked items should go on without the ended work (resume), with other dependencies, or not at all.'
        : stop.left ? `${stop.left} proposed item${stop.left === 1 ? ' is' : 's are'} not selected. Select ${stop.left === 1 ? 'it' : 'them'} to run ${stop.left === 1 ? 'it' : 'them'}.` : 'Nothing right now.',
      next: stop.running.length ? `Running: ${list(stop.running.map(quoted), 'en')}.${stop.next.length ? ` Then: ${list(stop.next.map(quoted), 'en')}.` : ''}`
        : stop.next.length ? `Next: ${list(stop.next.map(quoted), 'en')}.` : stop.state === 'done' ? 'All selected items have ended.' : 'Nothing is scheduled.',
    };
  }
}

const ZH = {
  role: (r: Role) => r === 'maker' ? '执行者' : r === 'planner' ? '规划者' : r === 'lead' ? '负责人' : '评审者',
  limit: {rounds: '轮数上限', turns: '回合上限', time: '执行时间额度', cost: '费用额度'},
  failure: {
    no_result: '代理结束了这一回合，但没有提交完整的结果。停下来等你的结果必须附带简报，没有简报的结果不会被接受。',
    time: '这一回合在代理完成之前就用完了时间。',
    connector: '这一回合中，与代理所在电脑的连接断开或被停止了。代理可能只完成了一部分工作。',
    cancelled: '这一回合在完成之前被取消了。',
    other: '这一回合没有产生结果就结束了。',
  } satisfies Record<Failure, string>,
  legacy: {
    plan: '执行者提出了一份计划，内容在下方的技术细节里。',
    question: '代理向你提了一个问题，内容在下方的技术细节里。',
    blocked: '代理无法继续，并说明了它需要什么，内容在下方的技术细节里。',
    approve: '评审者通过了这项工作，评审内容在下方的技术细节里。',
    reviews_in: '所有评审都已完成，内容在下方的技术细节里。',
    finished: '执行者已经完成了收尾指令，报告在下方的技术细节里。',
    repeated_finding: '评审者连续两轮提出了同一个问题，评审内容在下方的技术细节里。',
  },
};

function zh(stop: SystemStop, title: string): Parts {
  switch (stop.reason) {
    case 'limit': return {
      done: `${quoted(title)} 已停止，因为${ZH.limit[stop.limit]}（${stop.value}）${stop.duringTurn ? '在一个回合中用完了' : '已经达到'}。目前完成的工作都保留着。`,
      problems: stop.duringTurn ? '最后一个回合被中断，它的工作可能不完整，也没有经过评审。' : '没有丢失任何内容，但剩下的步骤还没有执行，也没有检查。',
      decision: '请选择：提高限额继续、按现状验收，或者停止这项工作。',
      next: '如果提高限额，下一步会立即开始；如果验收或停止，这个工作项就结束了。',
    };
    case 'turn_failed': return {
      done: `${quoted(title)} 中${ZH.role(stop.role)}的一个回合没有完成。${stop.code === 'room_tools_start_failed' ? '房间工具无法启动。' : stop.code === 'unsupported_model' ? '代理不支持所选模型。' : ZH.failure[failureKind(stop.code)]}`,
      problems: `这一回合的内容没有经过评审。技术原因：${stop.code}。${reported(stop, 'zh')}`,
      decision: stop.code === 'room_tools_start_failed' ? '请检查代理所在电脑的 Node.js 和 MCP 配置，重启连接器后再运行这一回合。'
        : stop.code === 'unsupported_model' ? '请选择受支持的模型或更换代理，然后重新运行这一回合。'
        : failureKind(stop.code) === 'connector'
        ? '请先确认代理的连接器正在运行，然后重新运行这一回合。也可以把这个角色交给另一个代理，或者停止这项工作。'
        : '请选择：重新运行这一回合、把这个角色交给另一个代理、按现状验收，或者停止这项工作。',
      next: '如果重新运行，同一步骤会带着原来的指令和你的备注重新开始。',
    };
    case 'cannot_start': return {
      done: `${quoted(title)} 的下一个回合无法开始，原因是${stop.code === 'work_connector_update_required' ? `${ZH.role(stop.role)}的连接器需要更新` : UNAVAILABLE.includes(stop.code) ? `${ZH.role(stop.role)}在这个房间里已经不可用` : `出现了错误（${stop.code}）`}。`,
      problems: '这一步还没有做任何工作。',
      decision: stop.code === 'finish_no_source' ? '验收的工作没有指明可以合并的分支和提交。请退回，让制作者补交分支及其完整提交，或者停止这项工作。' : '请重新连接或更新这个代理，或者把角色交给另一个代理，然后回复以重试。也可以停止这项工作。',
      next: '你回复之后，这一步会重新开始。',
    };
    case 'missed_steps': return {
      done: `处理 ${quoted(title)} 的代理停下了：它有 ${stop.count} 个步骤需要你的许可，但没有人及时答复。之前完成的工作都保留着。`,
      problems: '这些步骤没有执行。你没有拒绝这些步骤，即使下方代理自己的报告这样说。',
      decision: '请选择：让代理再问一次、不允许，或者停止这项工作。',
      next: '如果再问一次，你会看到这个步骤并选择允许或拒绝；如果不允许，代理会另找办法，或者说明无法继续。',
    };
    case 'approval_pending': return {
      done: `处理 ${quoted(title)} 的代理在执行某个操作之前请求你的批准。`,
      problems: '在你答复之前，这一回合会一直等待。',
      decision: '请在收件箱里批准或拒绝这个操作。',
      next: '你答复之后，这一回合会继续。',
    };
    case 'legacy_connector': return {
      done: `${ZH.legacy[stop.result]}这份简报由 Synauta 生成：代理的连接器版本较旧，无法发送简报。`,
      problems: 'Synauta 无法判断哪些内容检查过、哪些没有。请阅读下方的技术细节。更新代理的连接器后，就能收到它写的简报。',
      decision: stop.result === 'plan' ? '批准这份计划，或者附上备注退回。'
        : stop.result === 'question' ? '请回答这个问题。'
          : stop.result === 'blocked' ? '请提供代理需要的东西并回复，或者按现状验收，或者停止这项工作。'
            : stop.result === 'finished' ? '不需要你做什么。需要的话可以查看结果。'
              : stop.result === 'repeated_finding' ? '请给出继续的指导意见，或者按现状验收，或者停止这项工作。'
                : '验收这项工作、附上备注退回，或者停止。',
      next: stop.result === 'finished' ? '这个工作项已经完成。' : '工作会按你的选择继续或结束。',
    };
    case 'plan_item_ended': return {
      done: `计划中的 ${quoted(stop.item)} ${stop.state === 'stopped' ? '已被停止' : '失败了'}，所以计划暂停，后面的项目不会开始。`,
      problems: '这一项的结果没有被验收，后面的项目可能依赖它。',
      decision: '恢复计划，继续下一个已选的项目；或者停止计划。',
      next: '恢复后，下一个已选的项目会开始；停止后，不会再开始任何项目。',
    };
    case 'plan_item_cannot_start': return {
      done: `${quoted(stop.item)} 无法开始（${stop.code}），所以计划暂停了。`,
      problems: '这一项还没有做任何工作。可能有代理缺失、被停用或需要更新。',
      decision: '请检查这一项的角色和代理，然后恢复计划。也可以停止计划。',
      next: '恢复后，会再次尝试开始这一项。',
    };
    case 'plan_milestone': return {
      done: `${quoted(stop.item)} 已被验收，它是计划的一个里程碑，所以计划暂停，等你试用结果。`,
      problems: '没有报告问题。试用正是为了发现评审没发现的问题。',
      decision: `请试用：${unstopped(stop.tryout)}。然后继续计划，或者附上说明要求修改。`,
      next: stop.next.length ? `继续后，接下来是：${list(stop.next.map(quoted), 'zh')}。` : '继续后，正在运行的项目结束时计划也就结束了。',
    };
    case 'plan_lead_cannot_start': return {
      done: `计划的负责人无法接手回合（${stop.code}），所以计划暂停，没有跳过它继续。`,
      problems: '已验收的工作还没有整合。负责人的代理可能不存在、已停用或需要更新。',
      decision: '请检查负责人的代理，然后恢复计划。也可以在计划页面换一个负责人，或者不设负责人。',
      next: '恢复后会再次叫负责人。',
    };
    case 'plan_lead_ask': return {
      done: '计划的负责人暂停了计划，有一个只有你能做的决定。正在运行的项目会继续。',
      problems: stop.question,
      decision: `请选择：${list(stop.options.map(o => `"${o}"`), 'zh')}，或者用你自己的话回答。负责人建议：${stop.recommendation}`,
      next: '计划会继续，负责人按你的回答往下做。',
    };
    case 'plan_limit': return {
      done: `计划用完了${stop.limit === 'time' ? '执行时间额度' : '按量计费代理的费用上限'}（${stop.value}），所以暂停了。目前完成的工作都保留着。`,
      problems: '正在运行的回合会做完；在提高额度之前，不会开始新的回合或项目。',
      decision: '请选择：提高计划的额度继续，或者停止计划。',
      next: '如果提高额度，等待中的回合会立即开始，计划继续。',
    };
    case 'plan_paused': return {
      done: `${stop.by ? `你的助手“${stop.by}”` : '你'}暂停了这个计划。当前项目会继续，后面的项目不会开始。`,
      problems: '无。',
      decision: '想让下一项开始时，恢复计划；或者停止计划。',
      next: '恢复后，当前项目被验收时，下一个已选的项目就会开始。',
    };
    case 'plan_blocked': return {
      done: stop.ended.length ? `${list(stop.ended.map(e => `${quoted(e.title)} ${e.state === 'failed' ? '失败了' : '已被停止'}`), 'zh')}，依赖它的项目无法开始。现在没有别的项目可以运行，所以计划暂停了。${stop.circle ? '还有一些项目在互相等待，形成了循环。' : ''}`
        : '已选的项目通过依赖关系和计划顺序互相等待，形成了循环，没有一项能开始，所以计划暂停了。',
      problems: `正在等待的项目：${list(stop.blocked.map(quoted), 'zh')}。结束的那一项没有被验收。`,
      decision: stop.ended.length ? '恢复计划，让等待的项目不依赖它继续；或者先修改它们的依赖；或者停止计划。' : '请修改等待项目的依赖或顺序，或者取消选中其中一项，然后恢复计划。也可以停止计划。',
      next: '恢复后，等待的项目会按顺序开始；停止后，不会再开始任何项目。',
    };
    case 'plan_status': if (stop.state === 'completed') return {
      done: `你已验收这个计划：所有选中的项目都已完成（${list(stop.accepted.map(quoted), 'zh')}）。`,
      problems: '没有报告问题。', decision: stop.left ? `还有 ${stop.left} 个提议的项目没有选中，选中后计划会重新打开。` : '不需要做什么。', next: '计划已完成。',
    };
    if (stop.state === 'done') return {
      done: `所有选中的项目都已结束。${stop.accepted.length ? `已验收：${list(stop.accepted.map(quoted), 'zh')}。` : '没有项目被验收。'}`,
      problems: stop.unmet?.length ? `未达成就结束：${list(stop.unmet.map(quoted), 'zh')}。有这些项目在，计划无法完成。` : '没有：所有选中的项目都已完成。',
      decision: stop.complete ? '验收计划使其完成，或者先选中更多项目。' : '为剩下的工作添加并选中新项目，或者停止计划。',
      next: stop.complete ? '你验收后，计划即完成。' : '在选中的项目都完成并经你验收之前，计划保持未完成。',
    };
    return {
      done: stop.accepted.length ? `已验收：${list(stop.accepted.map(quoted), 'zh')}。` : '还没有项目被验收。',
      problems: stop.blocked.length ? `受阻：${list(stop.blocked.map(quoted), 'zh')}。它们依赖的项目没有被验收就结束了。` : '没有受阻的项目。',
      decision: stop.blocked.length ? '请决定受阻的项目是否不依赖结束的那一项继续（恢复计划）、改用别的依赖，还是不做了。'
        : stop.left ? `还有 ${stop.left} 个提议的项目没有选中，选中后才会运行。` : '现在不需要你做什么。',
      next: stop.running.length ? `正在进行：${list(stop.running.map(quoted), 'zh')}。${stop.next.length ? `之后：${list(stop.next.map(quoted), 'zh')}。` : ''}`
        : stop.next.length ? `下一步：${list(stop.next.map(quoted), 'zh')}。` : stop.state === 'done' ? '所有已选的项目都已结束。' : '目前没有安排。',
    };
  }
}

/** A short list in words: at most five names, then how many more. */
function list(names: string[], lang: Lang): string {
  const shown = names.slice(0, 5), more = names.length - shown.length;
  return lang === 'zh' ? shown.join('、') + (more ? ` 等另外 ${more} 项` : '') : shown.join(', ') + (more ? ` and ${more} more` : '');
}

/** A briefing built by the system from what is known, in the room's briefing language where Synauta has text for it. */
export function systemBriefing(stop: SystemStop, title: string, language: string, now = new Date()): StoredBriefingValue {
  const {lang, fallback} = builtInLanguage(language);
  const parts = lang === 'zh' ? zh(stop, title) : en(stop, title);
  if (stop.reason === 'plan_status' && stop.unselectedParts.length) {
    const names = list(stop.unselectedParts.map(quoted), lang);
    parts.done += lang === 'zh' ? `未选中，不计入完成条件：${names}。` : ` Not selected: ${names}. Only selected parts count toward completion.`;
  }
  return StoredBriefing.parse({...parts, source: 'system', participantId: null, language, fallback, reason: stop.reason, createdAt: now.toISOString()});
}

/** An agent's briefing, as stored. */
export function agentBriefing(parts: Parts, participantId: string, language: string, now = new Date()): StoredBriefingValue {
  return StoredBriefing.parse({...parts, source: 'agent', participantId, language, fallback: false, reason: null, createdAt: now.toISOString()});
}

const COLON: Record<Lang, string> = {en: ': ', zh: '：'};
/** The briefing as Markdown, with the four parts in order. */
export function briefingMarkdown(b: Pick<StoredBriefingValue, 'done' | 'problems' | 'decision' | 'next' | 'language'> & {fallback?: boolean}): string {
  const shown = renderedBriefingLanguage(b);
  const h = briefingHeadings(shown), sep = COLON[builtInLanguage(shown).lang];
  return [`**${h.done}**${sep}${b.done}`, `**${h.problems}**${sep}${b.problems}`, `**${h.decision}**${sep}${b.decision}`, `**${h.next}**${sep}${b.next}`].join('\n\n');
}
const MESSAGE = {
  en: {item: (t: string) => `Work item ${quoted(t)} needs you.`, done: (t: string) => `Work item ${quoted(t)} is complete.`, plan: (t: string) => `Plan ${quoted(t)} is paused for you.`,
    detail: 'Technical detail (results, files, checks) is in the work item.', planDetail: 'Technical detail is in the plan and its work items.'},
  zh: {item: (t: string) => `工作项 ${quoted(t)} 需要你处理。`, done: (t: string) => `工作项 ${quoted(t)} 已完成。`, plan: (t: string) => `工作计划 ${quoted(t)} 已暂停，等你处理。`,
    detail: '技术细节（结果、文件、检查）在工作项里。', planDetail: '技术细节在工作计划及其各项里。'},
};
/** A room message that puts the briefing first and points to the technical detail. */
export function briefingMessage(kind: 'item' | 'done' | 'plan', title: string, b: StoredBriefingValue): string {
  const lang = builtInLanguage(renderedBriefingLanguage(b)).lang, m = MESSAGE[lang];
  const fallback = b.fallback ? `; Synauta has no built-in text in ${b.language}, so it is in English` : '';
  // A combined review that mixes reviewers' text with Synauta's: say which part is Synauta's English.
  const mixed = b.reason === 'reviews' && b.source === 'system' && !b.fallback && builtInLanguage(b.language).fallback
    ? ` (from the reviewers, completed by Synauta; Synauta has no built-in text in ${b.language}, so its own parts are in English)` : '';
  const by = b.source === 'system' && (b.reason !== 'reviews' || b.fallback) ? (lang === 'zh' ? '（Synauta 根据已知信息生成）' : ` (built by Synauta from what is known${fallback})`) : mixed;
  return [`${m[kind](title)}${by}`, briefingMarkdown(b), kind === 'plan' ? m.planDetail : m.detail].join('\n\n');
}

type Review = {handle: string; verdict: 'approve' | 'changes_requested'; briefing: Parts | null};
const REVIEWS = {
  en: {verdict: (r: Review) => `@${r.handle} ${r.verdict === 'approve' ? 'approved' : 'requested changes'}`, sep: ': ',
    legacy: 'its connector is older and sent no briefing; its review is in the technical detail below.',
    disagree: (changes: string[], approved: string[]) => `The reviewers disagree: ${changes.join(', ')} requested changes, ${approved.join(', ')} approved.`,
    readAll: 'Read every reviewer\'s view before you decide. ',
    choices: 'Accept the work, send it back for another round with a note, or stop it.',
    next: 'If you accept, the work item is complete. If you send it back, the reviewers check it again with your note.'},
  zh: {verdict: (r: Review) => `@${r.handle} ${r.verdict === 'approve' ? '通过' : '要求修改'}`, sep: '：',
    legacy: '它的连接器版本较旧，没有发送简报；它的评审在下方的技术细节里。',
    disagree: (changes: string[], approved: string[]) => `评审者意见不一致：${changes.join('、')} 要求修改，${approved.join('、')} 通过。`,
    readAll: '请先看完每位评审者的意见再决定。',
    choices: '验收这项工作、附上备注退回再评审一轮，或者停止。',
    next: '验收后，这个工作项就完成了；退回的话，评审者会带着你的备注再检查一次。'},
};
/**
 * One briefing from several reviewers' verdicts: each reviewer's parts under their name, and the
 * disagreement first when they disagree, so one reviewer's risk is not hidden by another's approval.
 */
export function reviewsBriefing(reviews: Review[], title: string, language: string, now = new Date()): StoredBriefingValue {
  void title;
  const {lang, fallback} = builtInLanguage(language), t = REVIEWS[lang];
  // With no reviewer briefing the whole text is Synauta's; in a language without built-in text that is English.
  const allSystem = reviews.every(r => !r.briefing);
  const each = (part: keyof Parts) => reviews.map(r => `${t.verdict(r)}${t.sep}${r.briefing ? r.briefing[part] : t.legacy}`).join('\n');
  const changes = reviews.filter(r => r.verdict === 'changes_requested').map(r => `@${r.handle}`), approved = reviews.filter(r => r.verdict === 'approve').map(r => `@${r.handle}`);
  const disagree = changes.length > 0 && approved.length > 0;
  return StoredBriefing.parse({
    done: each('done'),
    problems: [disagree ? t.disagree(changes, approved) : '', each('problems')].filter(Boolean).join('\n'),
    decision: [`${disagree ? t.readAll : ''}${t.choices}`, each('decision')].join('\n'),
    // The workflow after the owner's choice, then what each reviewer expects to happen.
    next: [t.next, each('next')].join('\n'),
    // Agent text when every reviewer wrote a briefing; otherwise Synauta filled in for an older connector.
    source: reviews.every(r => r.briefing) ? 'agent' : 'system', participantId: null, language, fallback: fallback && allSystem, reason: 'reviews', createdAt: now.toISOString(),
  });
}
