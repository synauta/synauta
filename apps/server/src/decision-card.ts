// SPDX-License-Identifier: AGPL-3.0-only
// P10 decision cards: every question to the owner says what to decide, the options with what
// each leads to, and a recommendation. Built from what the item or plan waits for, in the room's
// briefing language where Synauta has text for it.
import type { z } from '@hono/zod-openapi';
import type { DecisionCard, WorkItem, WorkPending } from '@synauta/contracts';
import { DomainError } from './errors.js';
import { builtInLanguage } from './briefing.js';

type Card = z.infer<typeof DecisionCard>;
type Pending = z.infer<typeof WorkPending>;
type Action = Card['options'][number]['action'];
type Lang = 'en' | 'zh';

export type ItemFacts = {submitted: boolean; title: string; state: string; playbook: string; finishing: boolean;
  /** Q2: a finish with a target has not reported a valid integration yet, so accepting cannot complete the item. */
  finishRequired?: boolean; pending: Pending | null; finishInstruction: string | null; unmet: number; planner: boolean;
  /** Required external checks that block completion (Q2): accepting waives them, and the card says so first. */
  blocking?: number;
  blockers?: string[];
  readings?: Pick<WorkItem['blockingChecks'][number], 'status' | 'current' | 'revision' | 'supersedes'>[];
  notMet?: boolean;
  finding?: string;
  proposalCount?: number;
  /** How many steps of the last turn nobody answered. */
  missedSteps?: number;
  question?: string;
  /** finish-recovery: required checks that block plus check failures reported on an integrated commit and not resolved. */
  unresolved?: number;
  /** finish-recovery: no finish can complete under the current pin until the owner acts; sending back starts new work. */
  held?: boolean;
  /** finish-recovery: where the item's reviewed work already is. The card says so first: nothing is merged again. */
  merged?: {branch: string; revision: string} | null;
  /** tool-sign-in: the sign-in the item waits for. */
  signIn?: {tool: string; computer: string | null; flow: string; deferred?: boolean; expired: boolean} | null};
/** Shown on every sign-in card (tool-sign-in): the room never takes passwords or codes. */
export const SIGN_IN_WARNING = {en: 'Never post passwords or verification codes in the room.', zh: '不要把密码或验证码发到房间里。'} as const;
/** What a card says before anything else once the work is on its target, in one text for every view (finish-recovery). */
export const mergedNotice = (branch: string, revision: string, lang: Lang) => lang === 'zh' ? `工作已经合并到 ${branch}（${revision.slice(0, 12)}），不需要再次合并。`
  : `The work is already merged into ${branch} (${revision.slice(0, 12)}). Nothing has to be merged again.`;
/** The stops of a finish whose card offers new work while the finish is held (finish-recovery). */
export const HELD_FINISH_STOPS = ['blocked', 'question', 'turn_failed', 'checks_blocking', 'finish_conflict', 'permission'];
export type PlanFacts = {state: string; waitingFor: string | null; pending: string | null; milestone: string | null; planner: boolean;
  /** The lead's question, when the lead paused the plan (P10). */
  ask?: {question: string; options: string[]; recommendation: string} | null;
  /** The plan paused because its allowance is used up (P5). */
  limit?: boolean};

const T = {
  en: {
    stop: ['Stop work item', 'The work ends here; what was done is kept.'],
    accept: (finish: string | null, finishing: boolean) => ['Accept work item', finishing ? 'The item is accepted as it is; the finish is not run again.' : finish ? `The maker carries out the finish: ${finish}` : 'The item is accepted and the plan goes on.'],
    sendBack: ['Send back with a note', 'Another round: the maker works on your note.'],
    waive: (n: number, finish: string | null, finishing: boolean) => [`Waive ${n} blocking check${n === 1 ? '' : 's'} and accept`, `Accepted by your judgement with ${n === 1 ? 'a required check that does' : `${n} required checks that do`} not pass; each waiver is recorded with your note. ${finishing ? 'The finish is not run again.' : finish ? `The maker then carries out the finish: ${finish}` : 'The plan goes on.'}`],
    blockingRec: (n: number) => `${n} required check${n === 1 ? ' blocks' : 's block'} completion: read ${n === 1 ? 'it' : 'them'} first. Send the work back to fix or rerun ${n === 1 ? 'it' : 'them'}, or waive ${n === 1 ? 'it' : 'them'} with a note.`,
    checks_blocking: (t: string) => ({q: `Required checks block "${t}" from completing. Send it back to fix or rerun them, or waive them and accept?`, back: ['Send back with a note', 'The maker carries out the finish again with your note, and reports the checks again.']}),
    held: {back: ['Send back for new work', 'The finish stops here. The maker updates the work and hands in a new commit; it is reviewed again, and the next acceptance integrates it with every check read afresh.'], rec: 'The finish cannot complete as it stands, and a retry alone is refused: read why on the item. Send it back for new work, or stop.'},
    finish_no_source: (t: string) => ({q: `"${t}" names no branch at a known commit to integrate.`, back: ['Send back with a note', 'The maker hands in the branch with its full commit; after review and acceptance the finish integrates it.'], rec: 'Send it back so the maker hands in the branch with its commit.'}),
    // The same stop once the reviewed work is on the target: the title must not say that it could not be integrated.
    finish_merged: (t: string) => ({q: `"${t}" is already merged. Something else stopped its finish.`, answer: ['Retry the finish', 'The agent merges nothing again: it reads what is still open, such as a check that did not run, and completes the finish when that is done.'], back: ['Send back for new work', 'Only when the work itself must change: the maker hands in a new commit, which is reviewed again and then merged as well.'], rec: 'Read what is still open. When it only has to be run or read again, retry the finish; send it back only when the work itself must change.'}),
    finish_conflict: (t: string) => ({q: `The finish of "${t}" stopped: it could not integrate the work as reviewed.`, answer: ['Retry the finish', 'The agent reads the target again and integrates the same reviewed commit, or reports an integration it finds there; it never merges twice.'], back: ['Send back for new work', 'The maker updates the branch so it integrates cleanly; it is reviewed again, and the next acceptance integrates the new commit.'], rec: 'Read what stopped it. A conflict or a changed source branch needs new work: send it back. A target that changed needs a check first, then retry. Nothing was resolved automatically.'}),
    finish_unassigned: (t: string) => ({q: `No agent can carry out the finish of "${t}".`, answer: ['Start the finish', 'Once the maker\'s agent is connected with an up-to-date connector, it integrates the accepted work.'], rec: 'Reconnect or update the maker\'s agent, or reassign the maker, then start the finish. The item is not completed until the finish reports its integration.'}),
    answer: ['Answer', 'The agent continues with your answer.'],
    other: ['Write something else', 'The agent continues with your own words.'],
    approve_plan: (t: string) => ({q: `Approve the maker's plan for "${t}"?`, accept: ['Approve item plan', 'The maker starts the work on this plan.'], back: ['Send it back with a note', 'The maker revises the plan.'], rec: 'Approve if the plan covers the brief and its acceptance criteria.'}),
    ready: (t: string, unmet: number, reviews: boolean) => ({q: `Accept "${t}"?`, rec: reviews ? 'Read the reviews: accept if their findings need no more work, otherwise send it back with a note.' : unmet ? `${unmet} acceptance criteri${unmet === 1 ? 'on is' : 'a are'} not met or not checked: read ${unmet === 1 ? 'it' : 'them'} before accepting.` : 'Accept: the review found every acceptance criterion met.'}),
    repeated_finding: (t: string) => ({q: `The reviewer raised the same finding twice on "${t}". How should it go on?`, answer: ['Answer with guidance', 'The maker continues with your guidance.'], rec: 'Tell the maker how to settle the finding, or accept the work if the finding does not matter.'}),
    question: (t: string) => ({q: `The agent working on "${t}" asks you a question.`}),
    blocked: (t: string) => ({q: `The agent working on "${t}" cannot continue.`, answer: ['Answer when it has what it needs', 'The agent tries again.'], rec: 'Provide what it needs, or stop the work if it is not worth it.'}),
    permission: (t: string, n: number) => ({q: `"${t}" needs your permission for ${n === 1 ? 'a step' : `${n} steps`}. Nobody answered in time, so ${n === 1 ? 'it was' : 'they were'} not done. How should it go on?`,
      again: ['Ask me again', 'The agent tries again, and you see a new request to allow or deny.'], refuse: ['Do not allow', 'The agent is told that you refused. It finds another way or says that it cannot continue.'],
      rec: null}),
    limit: (t: string) => ({q: `"${t}" reached a limit. How should it go on?`, extend: ['Extend item limits', 'The work continues where it stopped.'], rec: 'Extend if the work is close to done; otherwise stop it.'}),
    turn_failed: (t: string) => ({q: `A turn of "${t}" could not run. How should it go on?`, answer: ['Retry turn', 'The same step starts over.'], rec: 'Check that the agent is connected, then run it again.'}),
    review_proposal: (t: string) => ({q: `The planner proposed the items of "${t}". Are they right?`, accept: ['Accept the proposal', 'Planning ends; select and start the items in the plan.'], back: ['Ask for a revision with a note', 'The planner proposes again.'], rec: 'Accept if the items reach the goal; select the ones to run.'}),
    approve_split: (t: string) => ({q: `The maker proposes to split "${t}" into smaller items.`, accept: ['Split it', 'The parts replace this item in the plan.'], back: ['Keep it whole', 'The maker continues the item as it is.'], rec: 'Split it if the parts are each small enough to review on their own.'}),
    approval_pending: () => ({q: 'An agent asks for your approval before an action.', rec: 'Approve or reject it in the Inbox.'}),
    sign_in: (tool: string, computer: string | null, command: boolean, expired: boolean) => ({
      q: expired ? `The sign-in for ${tool}${computer ? ` on ${computer}` : ''} expired.` : command ? `${tool} needs you to sign in on ${computer ?? 'the agent\'s computer'}: run the command below there.` : `${tool}${computer ? ` on ${computer}` : ''} needs you to sign in: open the page below and enter the code if there is one.`,
      done: ['I\'ve signed in', 'The agent checks that the tool is signed in and continues the same work.'],
      decline: ['I can\'t sign in', 'The agent continues without it, or says it is blocked.'],
      renew: ['Renew sign-in', 'The agent starts a fresh sign-in on its computer.'],
      rec: expired ? 'Renew sign-in, then sign in before it expires.' : `Sign in yourself on the tool's own page. ${SIGN_IN_WARNING.en}`}),
    plan: {
      milestone: (m: string) => ({q: `Milestone reached. Try this: ${m}`, resume: ['Continue the plan', 'The next items start.'], revise: ['Ask for changes', 'The planner revises the plan with your note.'], rec: 'Try it first; continue if it works as you expect.'}),
      paused: {q: 'The plan is paused. Should it go on?', resume: ['Resume the plan', 'The next selected items start when their turn comes.']},
      limit: {q: 'The plan used up its allowance. Should it go on?', extend: ['Extend the allowance', 'The turns that waited start and the plan goes on.'], rec: 'Extend if the remaining work is worth it; otherwise stop the plan.'},
      acceptance: {q: 'Every selected item is completed. Accept the plan?', accept: ['Accept plan', 'The plan is completed.'], rec: 'Accept once you have tried the results.'},
      stop: ['Stop plan', 'No further items start.'],
    },
  },
  zh: {
    stop: ['停止', '工作到此结束，已完成的内容会保留。'],
    accept: (finish: string | null, finishing: boolean) => ['按现状验收', finishing ? '按现状验收这一项，不再执行收尾。' : finish ? `制作者执行收尾：${finish}` : '验收这一项，计划继续。'],
    sendBack: ['附说明退回', '再做一轮：制作者按你的说明修改。'],
    waive: (n: number, finish: string | null, finishing: boolean) => [`豁免 ${n} 项阻塞检查并验收`, `按你的判断验收，其中有 ${n} 项必需检查未通过；每项豁免都会连同你的说明记录下来。${finishing ? '不再执行收尾。' : finish ? `之后制作者执行收尾：${finish}` : '计划继续。'}`],
    blockingRec: (n: number) => `有 ${n} 项必需检查阻止完成，请先看这些检查。可以退回让制作者修复或重跑，或者附说明豁免。`,
    checks_blocking: (t: string) => ({q: `必需检查阻止"${t}"完成。退回修复或重跑，还是豁免后验收？`, back: ['附说明退回', '制作者按你的说明重新执行收尾，并重新报告检查。']}),
    held: {back: ['退回做新的修改', '收尾到此为止。制作者更新工作并提交新的提交，再次评审；下次验收后收尾合并它，并重新读取每项检查。'], rec: '收尾按现状无法完成，单纯重试会被拒绝：原因见工作项。请退回做新的修改，或者停止。'},
    finish_no_source: (t: string) => ({q: `"${t}"没有指明可以合并的分支和提交。`, back: ['附说明退回', '制作者补交分支及其完整提交；评审和验收后，收尾会合并它。'], rec: '退回，让制作者补交分支及其提交。'}),
    finish_merged: (t: string) => ({q: `"${t}"已经合并。收尾因为别的原因停下了。`, answer: ['重试收尾', '代理不会再次合并：它重新读取还没完成的部分，例如没有运行的检查，完成后收尾就结束。'], back: ['退回做新的修改', '仅在工作本身需要修改时使用：制作者提交新的提交，再次评审后也会合并。'], rec: '先看还有什么没完成。如果只需要重新运行或读取，就重试收尾；只有工作本身需要修改时才退回。'}),
    finish_conflict: (t: string) => ({q: `"${t}"的收尾停下了：无法按评审通过的版本合并。`, answer: ['重试收尾', '代理重新读取目标分支，合并同一个评审通过的提交，或报告目标上已有的合并结果；不会重复合并。'], back: ['退回做新的修改', '制作者更新分支使其能干净合并，再次评审；下次验收后收尾合并新的提交。'], rec: '先看停下的原因。合并冲突或源分支变化需要新的修改：请退回。目标分支变化请先检查，再重试。系统没有自动处理任何冲突。'}),
    finish_unassigned: (t: string) => ({q: `没有代理能执行"${t}"的收尾。`, answer: ['开始收尾', '制作者的代理连接并使用最新连接器后，会合并验收通过的工作。'], rec: '请重新连接或更新制作者的代理，或者更换制作者，然后开始收尾。收尾报告合并结果之前，这一项不会完成。'}),
    answer: ['回答', '代理根据你的回答继续。'],
    other: ['自己写回答', '代理按你写的内容继续。'],
    approve_plan: (t: string) => ({q: `批准制作者为"${t}"做的计划吗？`, accept: ['批准计划', '制作者按这个计划开始工作。'], back: ['附说明退回', '制作者修改计划。'], rec: '计划覆盖了任务说明和验收标准就批准。'}),
    ready: (t: string, unmet: number, reviews: boolean) => ({q: `验收"${t}"吗？`, rec: reviews ? '先看评审意见：如果发现的问题不需要再处理就验收，否则附说明退回。' : unmet ? `有 ${unmet} 条验收标准未达到或未检查，验收前请先看一下。` : '可以验收：评审认为每条验收标准都已达到。'}),
    repeated_finding: (t: string) => ({q: `评审在"${t}"上连续两轮提出了同一个问题，接下来怎么办？`, answer: ['给出指导', '制作者按你的指导继续。'], rec: '告诉制作者如何解决这个问题；如果这个问题不重要，也可以直接验收。'}),
    question: (t: string) => ({q: `负责"${t}"的代理向你提了一个问题。`}),
    blocked: (t: string) => ({q: `负责"${t}"的代理无法继续。`, answer: ['提供所需后回答', '代理再试一次。'], rec: '提供它需要的东西；如果不值得，就停止这项工作。'}),
    permission: (t: string, n: number) => ({q: `"${t}"有 ${n} 个步骤需要你的许可。没有人及时答复，所以没有执行。接下来怎么办？`,
      again: ['再问我一次', '代理重新尝试这个步骤，你会看到新的请求，可以允许或拒绝。'], refuse: ['不允许', '代理会得知你拒绝了这个步骤，然后另找办法，或者说明无法继续。'],
      rec: null}),
    limit: (t: string) => ({q: `"${t}"达到了限额。接下来怎么办？`, extend: ['提高限额', '工作从停下的地方继续。'], rec: '如果快做完了就提高限额；否则停止。'}),
    turn_failed: (t: string) => ({q: `"${t}"的一个回合没能运行。接下来怎么办？`, answer: ['重新运行', '同一步骤重新开始。'], rec: '先确认代理已连接，再重新运行。'}),
    review_proposal: (t: string) => ({q: `规划者为"${t}"提出了工作项，对吗？`, accept: ['接受提议', '规划结束；在计划里选择并开始工作项。'], back: ['附说明要求修改', '规划者重新提出。'], rec: '这些工作项能达成目标就接受，再选择要运行的项目。'}),
    approve_split: (t: string) => ({q: `制作者提议把"${t}"拆成几个更小的项目。`, accept: ['拆分', '拆出的部分替换计划中的这一项。'], back: ['不拆分', '制作者按原样继续这一项。'], rec: '如果每个部分都小到可以单独评审，就拆分。'}),
    approval_pending: () => ({q: '一个代理在执行操作前请求你的批准。', rec: '请在收件箱中批准或拒绝。'}),
    sign_in: (tool: string, computer: string | null, command: boolean, expired: boolean) => ({
      q: expired ? `${tool}${computer ? `（${computer}）` : ''}的登录已过期。` : command ? `${tool} 需要你在 ${computer ?? '代理的电脑'} 上登录：在那台电脑上运行下面的命令。` : `${tool}${computer ? `（${computer}）` : ''}需要你登录：打开下面的页面，如有代码请输入。`,
      done: ['我已登录', '代理确认工具已登录，然后继续同一项工作。'],
      decline: ['我无法登录', '代理在没有登录的情况下继续，或者报告受阻。'],
      renew: ['重新登录', '代理重新发起登录，并发送新的请求。'],
      rec: expired ? '先重新登录，在过期前完成登录。' : `请在工具自己的页面上登录。${SIGN_IN_WARNING.zh}`}),
    plan: {
      milestone: (m: string) => ({q: `到达里程碑。请试用：${m}`, resume: ['继续计划', '接下来的项目开始。'], revise: ['要求修改', '规划者按你的说明修改计划。'], rec: '先试用；符合预期就继续。'}),
      paused: {q: '计划已暂停。要继续吗？', resume: ['恢复计划', '轮到时，已选的项目会开始。']},
      limit: {q: '计划用完了额度。要继续吗？', extend: ['提高额度', '等待中的回合开始，计划继续。'], rec: '剩下的工作值得做就提高额度；否则停止计划。'},
      acceptance: {q: '所有已选项目都已完成。验收整个计划吗？', accept: ['验收计划', '计划完成。'], rec: '试用过结果后再验收。'},
      stop: ['停止计划', '不再开始任何项目。'],
    },
  },
} as const;

/**
 * P10: the default Synauta takes when the owner does not answer in time. Only decisions that can be undone
 * have one: approving the maker's plan, running a failed turn again (once per item) and continuing after a
 * milestone. Accepting work, extending limits, answering questions and approving actions always wait.
 */
export function itemDefault(pending: Pending | null, state: string, rerunTaken: boolean, nextStage: string | null): Action | null {
  if (state !== 'waiting_for_you' || !pending) return null;
  if (pending.kind === 'approve_plan') return 'accept';
  // A finish or a lead turn may have delivered before it failed: running it again could deliver twice.
  if (pending.kind === 'turn_failed' && !rerunTaken && ['plan', 'make', 'review', 'planning'].includes(String(nextStage))) return 'answer';
  return null;
}
export const planDefault = (f: Pick<PlanFacts, 'state' | 'milestone' | 'ask'>): Action | null => f.state === 'paused' && f.milestone && !f.ask ? 'resume' : null;
/** The card with when and how Synauta decides by default; the label is the matching option's. */
export function withDefault(card: Card | null, action: Action | null, at: Date | null): Card | null {
  if (!card || !action || !at) return card;
  const option = card.options.find(o => o.action === action);
  return option ? {...card, byDefault: {action, label: option.label, at: at.toISOString()}} : card;
}

const opt = (action: Action, [label, leadsTo]: readonly [string, string] | readonly string[]) => ({action, label: label!, leadsTo: leadsTo!});

// Approving a plan, split or proposal uses the same action name without accepting the work.
export const acceptsWork = (kind?: Pending['kind']) => !['approve_plan', 'approve_split', 'review_proposal', 'confirm_goal'].includes(kind ?? '');

const fallback = {en: 'I accept without these checks', zh: '我接受这项工作，豁免这些检查'};
export function waiverHistory(note: string) {
  return note === fallback.en ? 'The owner gave no other reason.' : note === fallback.zh ? '主人没有提供其他理由。' : null;
}

/** Never turn reviewer text into an owner instruction. Keep the excerpt separate from the note. */
function decisionReasons(f: ItemFacts, action: Action, lang: Lang) {
  const zh = lang === 'zh', checks = f.readings ?? [], texts: string[] = [];
  let finding: string | undefined;
  if (action === 'accept' && checks.length && acceptsWork(f.pending?.kind)) {
    if (checks.every(c => c.current && c.status === 'cancelled'))
      texts.push(zh ? '这些检查都在完成前被取消了，我仍然接受。' : 'All these checks were cancelled before completion. I accept anyway.');
    if (checks.every(c => c.revision && c.supersedes?.status === 'passing' && c.supersedes.revision === c.revision))
      texts.push(zh ? '这些检查之前在各自的同一提交上通过了。' : 'Each check previously passed on the same commit as its listed result.');
    texts.push(fallback[lang]);
  } else if (action === 'send_back') {
    if (checks.some(c => c.current && c.status === 'cancelled')) texts.push(zh ? '重新运行已取消的检查' : 'Run the cancelled checks again');
    if (checks.some(c => c.current && c.status === 'failing')) texts.push(zh ? '修复失败的检查' : 'Fix the failing checks');
    if (f.notMet) texts.push(zh ? '满足尚未达到的验收标准' : 'Meet the criteria that are not met');
    if (texts.length < 3 && f.finding) {
      finding = Array.from(f.finding.replace(/[\p{C}\s]+/gu, ' ').trim()).slice(0, 120).join('');
      texts.push(zh ? '处理审查者指出的问题' : 'Address the reviewer’s findings');
    }
    if (!texts.length) texts.push(zh ? '请修改后重新提交' : 'Please revise and resubmit');
  }
  const verb = action === 'accept' ? (zh ? '豁免并验收' : 'Waive and accept') : (zh ? '退回' : 'Send back');
  return texts.length ? {reasons: texts.map((text, i) => ({number: i + 1, label: verb + ' · ' + (i + 1), text, recommended: false})), ...finding ? {finding} : {}} : {};
}

/** The decision card for a work item that waits for the owner; null when it does not. */
export function itemCard(f: ItemFacts, language: string): Card | null {
  if (!f.pending || !['waiting_for_you', 'ready_for_you'].includes(f.state)) return null;
  const lang: Lang = builtInLanguage(language).lang === 'zh' ? 'zh' : 'en', t = T[lang], stop = opt('stop', t.stop), blocking = f.blocking ?? 0;
  // Accepting while required checks block waives them: the option says so, and the card recommends reading them first.
  const accept = opt('accept', blocking ? t.waive(blocking, f.finishInstruction, f.finishing) : t.accept(f.finishInstruction, f.finishing));
  const full = itemCardFor(f as ItemFacts & {pending: Pending}, t, accept, stop);
  if (full && f.pending.kind === 'review_proposal' && f.proposalCount) {
    const leads = lang === 'zh' ? '接受提议并开始所选工作。' : 'Accept the proposal and start the chosen work.';
    full.options.unshift(opt('start_all', [lang === 'zh' ? `开始全部 ${f.proposalCount} 项` : `Start all ${f.proposalCount} item${f.proposalCount === 1 ? '' : 's'}`, leads]),
      opt('start_selected', [lang === 'zh' ? '开始所选工作' : 'Start selected', leads]));
  }
  const needsSubmission = !f.submitted && acceptsWork(f.pending.kind);
  const required = full && (f.finishRequired || needsSubmission) ? {...full, options: full.options.filter(o => o.action !== 'accept'), byDefault: full.byDefault?.action === 'accept' ? null : full.byDefault} : full;
  // A held finish (finish-recovery): whatever stopped the latest attempt, sending back for new work is offered first.
  const held = Boolean(required && f.held && f.finishing && HELD_FINISH_STOPS.includes(f.pending.kind));
  const card = required && held ? {...required, options: [opt('send_back', t.held.back), ...required.options.filter(o => o.action !== 'send_back')], recommendation: t.held.rec} : required;
  if (card) card.options = card.options.map(o => ({...o, ...decisionReasons(f, o.action, lang)}));
  const said = card && f.merged ? {...card, notice: mergedNotice(f.merged.branch, f.merged.revision, lang)} : card;
  return said && blocking && !held && acceptsWork(f.pending.kind) && said.options.some(o => o.action === 'accept') ? {...said, recommendation: t.blockingRec(blocking)} : said;
}
type Option = ReturnType<typeof opt>;
/** The agent's ready answers as the card shows them, numbered in their order. */
const readyParts = ({steps, answers}: Pending) => answers?.length ? {...steps?.length ? {steps} : {}, answers: answers.map((a, i) => ({number: i + 1, ...a}))} : null;
function itemCardFor(f: ItemFacts & {pending: Pending}, t: typeof T[Lang], accept: Option, stop: Option): Card | null {
  switch (f.pending.kind) {
    case 'finish_no_source': { const c = t.finish_no_source(f.title); return {question: c.q, options: [opt('send_back', c.back), stop], recommendation: c.rec, byDefault: null}; }
    case 'finish_conflict': { const c = f.merged ? t.finish_merged(f.title) : t.finish_conflict(f.title); return {question: c.q, options: [opt('answer', c.answer), opt('send_back', c.back), stop], recommendation: (f.unresolved ?? f.blocking) ? `${t.blockingRec(f.unresolved ?? f.blocking ?? 0).split(/[.。]/)[0]}. ${c.rec}` : c.rec, byDefault: null}; }
    case 'finish_unassigned': { const c = t.finish_unassigned(f.title); return {question: c.q, options: [opt('answer', c.answer), stop], recommendation: c.rec, byDefault: null}; }
    case 'checks_blocking': { const c = t.checks_blocking(f.title); return {question: [c.q, ...f.blockers ?? []].join('\n'), options: [opt('send_back', c.back), accept, stop], recommendation: null, byDefault: null}; }
    case 'approve_plan': { const c = t.approve_plan(f.title); return {question: c.q, options: [opt('accept', c.accept), opt('send_back', c.back), stop], recommendation: c.rec, byDefault: null}; }
    case 'ready': { const c = t.ready(f.title, f.unmet, f.playbook === 'review'); return {question: c.q, options: [accept, opt('send_back', t.sendBack), stop], recommendation: c.rec, byDefault: null}; }
    case 'repeated_finding': { const c = t.repeated_finding(f.title); return {question: c.q, options: [opt('answer', c.answer), accept, stop], recommendation: c.rec, byDefault: null}; }
    case 'question': { const c = t.question(f.title), ready = readyParts(f.pending); return {question: f.pending.ask || f.question || f.pending.detail || c.q, options: [opt('answer', ready ? t.other : t.answer), accept, stop], recommendation: null, ...ready, byDefault: null}; }
    case 'blocked': { const c = t.blocked(f.title), ready = readyParts(f.pending); return {question: f.pending.ask || c.q, options: [opt('answer', ready ? t.other : c.answer), accept, stop], recommendation: ready ? null : c.rec, ...ready, byDefault: null}; }
    case 'permission': { const c = t.permission(f.title, f.missedSteps ?? 1); return {question: c.q, options: [opt('ask_again', c.again), opt('refuse_step', c.refuse), stop], recommendation: c.rec, byDefault: null}; }
    case 'limit': { const c = t.limit(f.title); return {question: c.q, options: [opt('extend', c.extend), accept, stop], recommendation: c.rec, byDefault: null}; }
    case 'turn_failed': { const c = t.turn_failed(f.title); return {question: c.q, options: [opt('answer', c.answer), accept, stop], recommendation: c.rec, byDefault: null}; }
    case 'confirm_goal': return t === T.zh
      ? {question: '确认目标和总预算吗？', options: [opt('start_all', ['确认并开始', '按评审通过的计划开工。']), opt('send_back', ['要求修改', '制作人修改后重新评审。']), opt('stop', ['停止计划', '不会开始工作。'])], recommendation: null, byDefault: null}
      : {question: 'Confirm the goal and total budget?', options: [opt('start_all', ['Confirm and start', 'Start the reviewed items.']), opt('send_back', ['Ask for a revision', 'The maker revises the plan for another review.']), opt('stop', ['Stop plan', 'No work starts.'])], recommendation: null, byDefault: null};
    case 'review_proposal': { const c = t.review_proposal(f.title); return {question: c.q, options: [opt('accept', c.accept), opt('send_back', c.back), stop], recommendation: c.rec, byDefault: null}; }
    case 'approve_split': { const c = t.approve_split(f.title); return {question: c.q, options: [opt('accept', c.accept), opt('send_back', c.back), stop], recommendation: c.rec, byDefault: null}; }
    case 'approval_pending': { const c = t.approval_pending(); return {question: c.q, options: [], recommendation: c.rec, byDefault: null}; }
    case 'sign_in': {
      if (!f.signIn) return null;
      const c = t.sign_in(f.signIn.tool, f.signIn.computer, f.signIn.flow === 'command', f.signIn.expired);
      if (f.signIn.flow === 'link' && !f.signIn.deferred) {
        const zh = t === T.zh;
        return {question: f.signIn.expired ? c.q : zh ? '您已完成登录吗？' : 'Have you signed in?',
          options: [...(f.signIn.expired ? [] : [opt('signed_in', [zh ? '我已登录' : 'I have signed in', c.done[1]!])]),
            opt('renew_sign_in', [zh ? '获取新链接' : 'Get a new link', c.renew[1]!]),
            opt('decline_sign_in', [zh ? '我无法完成' : 'I cannot do this', c.decline[1]!])],
          recommendation: null, byDefault: null};
      }
      if (f.signIn.deferred) return {question: f.pending.detail, options: [opt('renew_sign_in', [t === T.zh ? '打开登录' : 'Open sign-in for ' + f.signIn.tool, c.renew[1]!]), opt('decline_sign_in', c.decline), stop], recommendation: null, byDefault: null};
      return {question: c.q, options: [f.signIn.expired ? opt('renew_sign_in', c.renew) : opt('signed_in', c.done), opt('decline_sign_in', c.decline), stop], recommendation: c.rec, byDefault: null};
    }
  }
  return null;
}

/** The decision card for a plan that waits for the owner; null when it does not. */
export function planCard(f: PlanFacts, language: string): Card | null {
  const lang: Lang = builtInLanguage(language).lang === 'zh' ? 'zh' : 'en', t = T[lang].plan, stop = opt('stop', t.stop);
  if (f.state === 'paused' && f.ask) {
    const leads = lang === 'zh' ? '计划继续，负责人按这个回答往下做。' : 'The plan continues and the lead goes on with this answer.';
    return {question: f.ask.question, options: [...f.ask.options.slice(0, 3).map(o => opt('answer', [o, leads])), stop].slice(0, 4), recommendation: f.ask.recommendation, byDefault: null};
  }
  if (f.state === 'paused' && f.milestone) {
    const c = t.milestone(f.milestone);
    return {question: c.q, options: [opt('resume', c.resume), ...f.planner ? [opt('revise', c.revise)] : [], stop], recommendation: c.rec, byDefault: null};
  }
  if (f.state === 'paused' && f.limit) return {question: t.limit.q, options: [opt('extend', t.limit.extend), stop], recommendation: t.limit.rec, byDefault: null};
  if (f.state === 'paused') return {question: t.paused.q, options: [opt('resume', t.paused.resume), stop], recommendation: null, byDefault: null};
  if (f.waitingFor === 'acceptance') return {question: t.acceptance.q, options: [opt('accept', t.acceptance.accept)], recommendation: t.acceptance.rec, byDefault: null};
  return null;
}

/** Under the room lock, compare the owner's rendered wait with the current one.
 * Older clients and controls outside a decision have no precondition. */
export function checkDecision(row: { [key: string]: unknown }, expected?: string) {
  if (expected !== undefined && expected !== row.decision_id) throw new DomainError('decision_closed_or_changed', 409);
}

export function identifyDecision(card: Card | null, id: unknown, since?: unknown): Card | null {
  if (!card) return null;
  const text = card.question.trim().replace(/\s+/g, ' ');
  return {...card, decisionId: String(id), ...(since instanceof Date ? {waitingSince: since.toISOString()} : {}),
    ...(text.length > 180 ? {summary: text.slice(0, 179) + '…'} : {})};
}
