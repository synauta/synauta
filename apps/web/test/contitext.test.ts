// SPDX-License-Identifier: AGPL-3.0-only
import { createElement as h } from 'react';
import { renderToStaticMarkup as render } from 'react-dom/server';
import { expect, it } from 'vitest';
import type { Message, Room } from '@synauta/contracts';
import { canSave, ReadersText, RecordQuestion, RoomChoiceView, type Lookup, SentText } from '../src/contitext.js';
import { recordingReason, RoomProjectView, type Recording } from '../src/room-project.js';

const text = (html: string) => html.replace(/<[^>]+>/g, '').replace(/&#x27;/g, "'");
const view = (value: Partial<Parameters<typeof RoomProjectView>[0]>) => render(h(RoomProjectView, {project: 'team/demo', repository: null, recording: null, handoff: null, problem: '', settings: () => {}, ...value}));
const last = {id: 'one', kind: 'decision', text: 'Keep the north entrance.', at: '2026-01-02T10:00:00Z'};

it('names what is sent without contradicting Save to project', () => {
  const sent = text(render(h(SentText)));
  expect(sent).toContain('results and decisions');
  expect(sent).toContain('never sends messages or files by itself');
  expect(sent).toContain('only when you choose Save to project');
});

it('says who can read the project and warns when it is shared, foreign, read-only or unknown', () => {
  const show = (readers: Parameters<typeof ReadersText>[0]['readers'], project = 'sample/demo') => render(h(ReadersText, {project, readers}));
  const alone = show({mine: true, role: 'owner', others: []});
  expect(text(alone)).toContain('only you'); expect(alone).not.toContain('contitext-warning');
  const shared = show({mine: true, role: 'owner', others: [{user: 'robin', name: 'Robin Example'}]});
  expect(shared).toContain('contitext-warning'); expect(text(shared)).toMatch(/This project is shared\..*Robin Example \(robin\)/);
  const foreign = text(show({mine: false, role: 'writer', others: [{user: 'team', name: null}]}, 'team/demo'));
  expect(foreign).toContain('This project belongs to team, not to you.');
  expect(text(show({mine: false, role: 'reader', others: [{user: 'team', name: null}]}, 'team/demo'))).toContain('cannot write to it');
  expect(text(show(null))).toContain('could not check');
});

it('asks only a room with an exact project and no answer yet', () => {
  const ask = (contitextProject: string | null, recordMilestones: boolean | null) =>
    render(h(RecordQuestion, {room: {id: 'room', contitextProject, recordMilestones}, changed: async () => {}}));
  expect(text(ask('team/demo', null))).toContain('nothing is sent until you answer');
  for (const [project, answer] of [['team/demo', true], ['team/demo', false], [null, null], ['demo', null]] as const) expect(ask(project, answer)).toBe('');
});

it('shows the last entry, or each reason for having none, and nothing without project and repository', () => {
  expect(view({project: null})).toBe('');
  const repository = text(view({project: null, repository: 'Demo checkout'}));
  expect(repository).toContain('Demo checkout'); expect(repository).not.toContain('Contitext');
  const written = view({recording: {reason: null, last}});
  expect(text(written)).toContain('Last entry · Decision'); expect(written).toContain('dateTime="2026-01-02T10:00:00Z"');
  expect(written).not.toContain('room-project-reason');
  const reasons = ['choice_required','sign_in_again','undecided','off','pending','empty','no_write_permission','project_unavailable','unavailable'];
  expect(new Set(reasons.map(recordingReason)).size).toBe(reasons.length);
  for (const reason of reasons) expect(text(view({recording: {reason, last: null}}))).toContain(recordingReason(reason));
  // A failed write keeps the earlier entry; a failed read replaces only "no entry yet".
  expect(text(view({recording: {reason: 'no_write_permission', last}}))).toMatch(/north entrance.*no permission to write/);
  const empty: Recording = {reason: 'empty', last: null};
  expect(text(view({recording: empty, problem: 'Cannot open.'}))).toContain('Cannot open.');
  expect(text(view({recording: {reason: 'sign_in_again', last: null}, problem: 'Cannot open.'}))).not.toContain('Cannot open.');
});

it('offers Save to project only where recording is on, and not on system messages', () => {
  const room = {contitextProject: 'team/demo', recordMilestones: true} as Room, person = {authorKind: 'human'} as Message;
  expect(canSave(room, person)).toBe(true);
  expect(canSave(room, {authorKind: 'participant'} as Message)).toBe(true);
  expect(canSave(room, {authorKind: 'system'} as Message)).toBe(false);
  for (const other of [{...room, recordMilestones: false}, {...room, recordMilestones: null}, {...room, contitextProject: null}, {...room, contitextProject: 'demo'}]) expect(canSave(other, person)).toBe(false);
  expect(canSave(undefined, person)).toBe(false);
});

it('asks a new room for its project unless it is certain that no account is linked', () => {
  const show = (lookup: Lookup, linked: boolean, value?: string | null) => render(h(RoomChoiceView, {lookup, linked, value, projectError: '',
    projects: linked ? [{ref: 'team/demo', fullName: 'team/demo', displayName: 'Demo', role: 'writer'}] : [], onChange: () => {}, retry: () => {}}));
  expect(show('off', false)).toBe(''); expect(show('ready', false)).toBe('');
  for (const [lookup, linked] of [['loading', false], ['failed', false], ['ready', true]] as const) {
    const html = show(lookup, linked);
    // An unanswered required choice keeps the browser from sending the form; None is always possible.
    expect(html).toMatch(/<select required=""><option value="" disabled="" selected="">/); expect(html).toContain('value="none"');
    expect(show(lookup, linked, null)).toContain('value="none" selected=""');
  }
  expect(show('ready', true)).toContain('team/demo'); expect(show('failed', false)).toContain('try again');
});
