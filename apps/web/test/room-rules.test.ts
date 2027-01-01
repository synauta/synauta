// SPDX-License-Identifier: AGPL-3.0-only
import {expect, it, vi} from 'vitest';
import {chooseRules, roomAuthorization, rulesPayload, startRules} from '../src/room-rules.js';
import {readTemplate, type Template} from '../src/templates.js';

const general: Template = {
  id:'general',scope:'site',version:4,archived:false,name:'Planning',description:'Weekly notes',
  rules:'Write a summary.',createdAt:'2026-01-01T00:00:00Z',
};
const blank: Template = {...general,id:'blank',rules:'',name:'Blank'};

it('uses the installed General version and never fills in a missing default from source', () => {
  expect(rulesPayload(startRules([blank,general]))).toEqual({rules:general.rules,rulesTemplate:'general',rulesTemplateVersion:4});
  expect(rulesPayload(startRules([blank]))).toEqual({rules:'',rulesTemplate:null});
});

it('asks before discarding edited or custom rules and keeps the selection on cancel', () => {
  const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
  const draft = {rules:'Local text',base:general};
  expect(chooseRules(draft,blank,confirm)).toBe(draft);
  expect(chooseRules(draft,blank,confirm)).toEqual({rules:'',base:blank});
  expect(confirm).toHaveBeenCalledTimes(2);
  const custom = {...draft,base:null};
  expect(chooseRules(custom,general,() => false)).toBe(custom);
});

it('warns even for deliberately cleared rules and skips the question for unchanged database text', () => {
  const confirm = vi.fn(() => false);
  expect(chooseRules(startRules([general]),blank,confirm).base).toBe(blank);
  expect(confirm).not.toHaveBeenCalled();
  expect(chooseRules({base:general,rules:''},general,confirm).rules).toBe('');
  expect(confirm).toHaveBeenCalledOnce();
});

it('pins even a blank template and keeps the existing version when editing locally', () => {
  const saved = {rulesTemplate:'general',rules:general.rules};
  expect(rulesPayload(startRules([general]),saved)).toEqual({});
  expect(rulesPayload({rules:'',base:general},saved)).toEqual({rules:''});
  expect(rulesPayload({rules:'',base:blank},saved)).toEqual({rules:'',rulesTemplate:'blank',rulesTemplateVersion:4});
});

it('accepts a portable file and rejects malformed, oversized or extra fields before upload', async () => {
  const content = {format:'synauta.room-template.v1',name:'Report',description:'',rules:'Write.'};
  const read = (text: string) => readTemplate(new File([text],'rules.json'));
  expect(await read(JSON.stringify(content))).toEqual(content);
  expect(await read('{')).toBeNull();
  expect(await read(JSON.stringify({...content,scope:'site'}))).toBeNull();
  expect(await read(JSON.stringify(content)+' '.repeat(65536))).toBeNull();
});

it('requires confirmation for this selection and keeps manual settings when unchecked', () => {
  const suggestedAuthorization = {level:'hands_off',rows:{spend:'never'}} as const;
  const draft = startRules([{...general,suggestedAuthorization}]);
  const balanced = {level:'balanced',rows:{}} as const;
  expect(roomAuthorization(draft,balanced)).toEqual(balanced);
  const confirmed = {...draft,confirmed:true};
  expect(roomAuthorization(confirmed,balanced)).toEqual(suggestedAuthorization);
  expect(roomAuthorization({...confirmed,confirmed:false},balanced)).toEqual(balanced);
  const changed = chooseRules(confirmed,{...blank,suggestedAuthorization},() => true);
  expect(roomAuthorization(changed,balanced)).toEqual(balanced);
  const current = {level:'careful',rows:{accept:'automatic'}} as const;
  expect(roomAuthorization(draft,current)).toEqual(current);
  expect(roomAuthorization(confirmed,current)).toEqual(suggestedAuthorization);
});
