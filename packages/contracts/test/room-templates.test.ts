// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { ROOM_RULES_MAX_LENGTH, ROOM_TEMPLATES, RoomCreate, RoomPatch, TranscriptContext, describeRoomRules, roomTemplate } from '../src/index.js';

describe('room templates', () => {
  it('offers general, software development and blank starting points within the rules limit', () => {
    expect(ROOM_TEMPLATES.map(template => template.id)).toEqual(['general', 'software', 'blank']);
    for (const template of ROOM_TEMPLATES) {
      expect(template.rules.length).toBeLessThanOrEqual(ROOM_RULES_MAX_LENGTH);
      expect(RoomCreate.parse({title: 'Example', rules: template.rules}).rules).toBe(template.rules.trim());
    }
    expect(roomTemplate('blank').rules).toBe('');
  });

  it('gives the general template a rules guide and maker, reviewer and tester instructions', () => {
    const rules = roomTemplate('general').rules;
    for (const heading of ['## Purpose', '## Working together', '## Maker', '## Reviewer', '## Tester']) expect(rules).toContain(heading);
  });

  it('adds the contribution rules to the software development template', () => {
    const rules = roomTemplate('software').rules;
    expect(rules.startsWith(roomTemplate('general').rules)).toBe(true);
    for (const rule of [/author identity already configured/, /co-author or other attribution trailers/, /Never commit secrets/, /private names, local machine paths, private host names/, /separate branch or working copy for each item/, /Run the project's checks/, /Do not push to protected branches, merge/]) expect(rules).toMatch(rule);
  });

  it('contains no private names, paths, hosts or addresses', () => {
    for (const {rules} of ROOM_TEMPLATES) {
      expect(rules).not.toMatch(/\/(?:Users|home|root)\/|[A-Za-z]:\\/);
      expect(rules).not.toMatch(/[\w.+-]+@[\w-]+\.[\w.]+/);
      expect(rules).not.toMatch(/\b\d{1,3}(?:\.\d{1,3}){3}\b|\blocalhost\b|\.(?:local|lan|internal)\b/);
      for (const url of rules.match(/https?:\/\/[^\s)]*[^\s).,]/g) ?? []) expect(new URL(url).hostname).toBe('example.com');
    }
  });

  it('bounds room rules on create, change and delivery', () => {
    expect(RoomCreate.parse({title: 'Example'}).rules).toBe('');
    expect(RoomPatch.safeParse({rules: 'x'.repeat(ROOM_RULES_MAX_LENGTH + 1)}).success).toBe(false);
    const context = {fromSeq: 1, uptoSeq: 1, triggerMessageId: '4fc7adba-1732-4b3f-a875-27685de9c1e2', roomTitle: 'Example', messages: [], summary: null};
    expect(TranscriptContext.safeParse({...context, rules: ''}).success).toBe(false);
    expect(TranscriptContext.parse({...context, rules: 'Be brief.'}).rules).toBe('Be brief.');
  });
});

describe('describing room rules', () => {
  const general = roomTemplate('general').rules, software = roomTemplate('software').rules;
  it('names the template when the rules are unchanged', () => {
    expect(describeRoomRules(software, 'software')).toEqual({kind: 'template', templateId: 'software', label: 'Software development'});
    expect(describeRoomRules(general, null)).toEqual({kind: 'template', templateId: 'general', label: 'General'});
  });
  it('marks a template edited after it was chosen, keeping where it started', () => {
    expect(describeRoomRules(software + '\n## Reporting\n- Brief the owner.', 'software').label).toBe('Software development (edited)');
    expect(describeRoomRules('Rewritten from the top.', 'software')).toEqual({kind: 'edited', templateId: 'software', label: 'Software development (edited)'});
  });
  it('finds the starting template for rooms that did not record one', () => {
    expect(describeRoomRules(software + '\n- One more rule.', null)).toEqual({kind: 'edited', templateId: 'software', label: 'Software development (edited)'});
    expect(describeRoomRules(general + '\n- One more rule.', null).templateId).toBe('general');
  });
  it('tells agents to own the work and run long steps with their own tools, and still knows the rules as shipped before', () => {
    const long = general.split('\n').find(l => l.startsWith('- Own the work you are given until its result.'))!;
    const signIn = general.split('\n').find(l => l.startsWith('- Sign-ins, two-factor codes and human verification'))!;
    expect(long).toContain('report progress while they run instead of stopping to wait');
    expect(signIn).toContain('never try to get around them or ask for passwords or codes in the room');
    expect(software).toContain(long); expect(software).toContain(signIn);
    // Text as shipped with the long-steps line but before the sign-in line is still the template.
    expect(describeRoomRules(general.replace(signIn + '\n', ''), 'general')).toEqual({kind: 'template', templateId: 'general', label: 'General'});
    // Rooms created from the template before 0.4.1 keep their text, and it is still that template.
    const before = (rules: string) => rules.split('\n## Acceptance and review\n')[0]!.replace(signIn + '\n', '').replace(long + '\n', '');
    expect(describeRoomRules(before(general), 'general')).toEqual({kind: 'template', templateId: 'general', label: 'General'});
    expect(describeRoomRules(before(software), null)).toEqual({kind: 'template', templateId: 'software', label: 'Software development'});
    expect(describeRoomRules(before(general) + '\n- One more rule.', null).templateId).toBe('general');
  });
  it('ends software reviews when the listed cases pass, and still knows the rules as shipped before that section', () => {
    const at = software.indexOf('\n## Acceptance and review\n');
    expect(at).toBeGreaterThan(0);
    expect(software.slice(at)).toContain('Report any other edge case you find as a follow-up');
    expect(general).not.toContain('## Acceptance and review');
    const earlier = software.slice(0, at);
    expect(earlier.trimEnd().endsWith('- Report the branch and the final commit.')).toBe(true);
    for (const base of ['software', null] as const) {
      expect(describeRoomRules(earlier, base)).toEqual({kind: 'template', templateId: 'software', label: 'Software development'});
    }
    expect(describeRoomRules(earlier + '\n- One more rule.', null)).toEqual({kind: 'edited', templateId: 'software', label: 'Software development (edited)'});
  });
  it('calls other text custom and empty text no rules', () => {
    expect(describeRoomRules('Reply in plain language.', null)).toEqual({kind: 'custom', templateId: null, label: 'Custom'});
    expect(describeRoomRules('  ', 'software')).toEqual({kind: 'none', templateId: null, label: 'No rules'});
  });
});
