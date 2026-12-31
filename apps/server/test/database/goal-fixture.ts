// SPDX-License-Identifier: AGPL-3.0-only
import {PLAN_QUESTIONS, TurnResult} from '@synauta/contracts';

export const page = {
  outcomes: [{use: 'A park for the clean-up day', deliveredBy: [{item: 'park', criterion: 1}]}],
  excluded: ['Catering'], inputs: ['Attendance'], decisions: ['Choose a date'], signIns: ['Park portal'],
  authorizations: ['Request a reservation'], personalTests: ['Show the pass on your phone'],
  commands: ['pnpm test'], time: 'Two hours', cost: 'Free',
};
export const review = TurnResult.parse({
  type: 'verdict', verdict: 'approve', summary: 'The park is covered.',
  criteria: PLAN_QUESTIONS.map((_, i) => ({criterion: i + 1, status: 'met',
    reason: ['The park is covered', 'Check written confirmation', 'Booking can start', 'Choose a date first', 'Check availability early'][i],
    evidence: ['park', 'park criterion 1', 'park has no prerequisites', 'Goal page decisions', 'The reservation date is open'][i]})),
  briefing: {done: 'Reviewed the plan.', problems: 'The park may be busy.', decision: 'Confirm the goal.', next: 'Book the park.'},
});
