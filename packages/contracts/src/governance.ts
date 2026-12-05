// SPDX-License-Identifier: Apache-2.0
import { z } from '@hono/zod-openapi';
import { isAlias, parseDocument, visit } from 'yaml';

export const GovernanceId = z.string().regex(/^[a-z][a-z0-9_.-]{0,79}$/);
export const DecisionLevel = z.enum(['L0', 'L1', 'L2', 'L3']);
export const GoalStatus = z.enum(['on_track', 'at_risk', 'blocked', 'done']);
const prose = (max: number) => z.string().trim().min(1).max(max);
const dollars = z.number().finite().min(0).max(1_000_000);
export const DecisionCategory = z.enum(['planning', 'prioritization', 'specification', 'review', 'goal_progress', 'governance', 'external_communication', 'pricing', 'licensing', 'deletion_of_user_data', 'production_deploy']);
const timezone = z.string().min(1).max(100).refine(value => {
  try { new Intl.DateTimeFormat('en', { timeZone: value }); return true; } catch { return false; }
}, 'Use an IANA timezone');
// v0.3 has one daily Council occurrence; arbitrary cron is intentionally unsupported.
const dailyCron = z.string().regex(/^(?:[0-9]|[1-5][0-9]) (?:[0-9]|1[0-9]|2[0-3]) \* \* \*$/, 'Use a daily minute hour * * * schedule');
export const GovernanceCharter = z.strictObject({
  schema: z.literal('synauta/charter@1'), workspace: GovernanceId,
  mission: prose(4000), principles: z.array(prose(500)).max(40), constraints: z.array(prose(1000)).max(40),
  budget: z.strictObject({ monthly_usd: dollars }),
  council: z.strictObject({ schedule: dailyCron, timezone, max_session_minutes: z.number().int().min(1).max(1440), max_session_cost_usd: dollars }),
  autonomy: z.strictObject({ default_level: DecisionLevel }),
});
export const GovernanceGoal = z.strictObject({
  schema: z.literal('synauta/goal@1'), id: GovernanceId, title: prose(200), outcome: prose(4000), measure: prose(2000),
  priority: z.enum(['low', 'normal', 'high', 'critical']), due: z.iso.date().optional(), owner: prose(100),
});
export const GovernancePolicyRule = z.union([
  z.strictObject({ when: z.strictObject({ changes_governance: z.boolean().optional(), cost_usd_over: dollars.optional(), category: z.array(DecisionCategory).min(1).max(20).optional() }).refine(value => Object.keys(value).length > 0, 'A rule needs a condition'), level: DecisionLevel }),
  z.strictObject({ default: DecisionLevel }),
]);
export const GovernancePolicies = z.strictObject({ schema: z.literal('synauta/policies@1'), rules: z.array(GovernancePolicyRule).min(1).max(100) }).superRefine((value, ctx) => {
  const defaults = value.rules.flatMap((rule, i) => 'default' in rule ? [i] : []);
  if (defaults.length > 1 || defaults.length === 1 && defaults[0] !== value.rules.length - 1)
    ctx.addIssue({ code: 'custom', path: ['rules'], message: 'At most one default rule, placed last' });
});
export const GovernanceRoles = z.strictObject({
  schema: z.literal('synauta/roles@1'),
  agents: z.array(z.strictObject({ id: GovernanceId, roles: z.array(z.enum(['participate', 'propose', 'review'])).min(1).max(3), goals: z.array(GovernanceId).max(100).default([]) })).max(64),
});
export const GovernanceBundle = z.strictObject({
  charter: GovernanceCharter, policies: GovernancePolicies, roles: GovernanceRoles, goals: z.array(GovernanceGoal).min(1).max(100),
}).superRefine((value, ctx) => {
  if (value.charter.council.max_session_cost_usd > value.charter.budget.monthly_usd)
    ctx.addIssue({ code: 'custom', path: ['charter', 'council', 'max_session_cost_usd'], message: 'Session budget exceeds monthly budget' });
  const goals = new Set<string>();
  value.goals.forEach((goal, i) => {
    if (goals.has(goal.id)) ctx.addIssue({ code: 'custom', path: ['goals', i, 'id'], message: 'Duplicate goal ID' });
    goals.add(goal.id);
  });
  const agents = new Set<string>();
  value.roles.agents.forEach((agent, i) => {
    if (agents.has(agent.id)) ctx.addIssue({ code: 'custom', path: ['roles', 'agents', i, 'id'], message: 'Duplicate agent ID' });
    agents.add(agent.id);
    if (new Set(agent.roles).size !== agent.roles.length || new Set(agent.goals).size !== agent.goals.length)
      ctx.addIssue({ code: 'custom', path: ['roles', 'agents', i], message: 'Duplicate role or goal reference' });
    agent.goals.forEach((goal, j) => { if (!goals.has(goal)) ctx.addIssue({ code: 'custom', path: ['roles', 'agents', i, 'goals', j], message: 'Unknown goal reference' }); });
  });
});
export type GovernanceSnapshot = z.infer<typeof GovernanceBundle>;
export type GovernanceIssue = { file: string; path: string; message: string };
export type GovernanceValidation = { ok: true; snapshot: GovernanceSnapshot; issues: [] } | { ok: false; issues: GovernanceIssue[] };
export const GOVERNANCE_LIMITS = { fileBytes: 65536, bundleBytes: 1_048_576, files: 103 } as const;

/** Pure bounded parser shared by CLI and reconciler. Never returns source excerpts. */
export function validateGovernanceFiles(files: Record<string, string>): GovernanceValidation {
  const issues: GovernanceIssue[] = [];
  const names = Object.keys(files).sort();
  if (names.length > GOVERNANCE_LIMITS.files || names.reduce((n, name) => n + new TextEncoder().encode(files[name]).length, 0) > GOVERNANCE_LIMITS.bundleBytes)
    return { ok: false, issues: [{ file: 'governance', path: '', message: 'Governance bundle exceeds size limits' }] };
  const parsed: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const name of names) {
    if (!/^(charter|policies|roles)\.yaml$|^goals\/[a-z][a-z0-9_.-]{0,79}\.yaml$/.test(name)) {
      issues.push({ file: 'governance', path: '', message: 'Unexpected governance file path' }); continue;
    }
    const source = files[name]!;
    if (new TextEncoder().encode(source).length > GOVERNANCE_LIMITS.fileBytes) {
      issues.push({ file: name, path: '', message: 'File exceeds 64 KiB' }); continue;
    }
    try {
      const doc = parseDocument(source, { version: '1.2', schema: 'core', uniqueKeys: true, stringKeys: true, prettyErrors: false });
      let unsafe = false;
      visit(doc, (_key, node) => { if (isAlias(node) || node && typeof node === 'object' && ('anchor' in node && node.anchor || 'tag' in node && node.tag)) unsafe = true; });
      if (unsafe || doc.errors.length || doc.warnings.length) throw new Error('invalid_yaml');
      parsed[name] = doc.toJS({ maxAliasCount: 0 }) as unknown;
    } catch { issues.push({ file: name, path: '', message: 'Use one valid YAML 1.2 document without aliases, anchors, tags or duplicate keys' }); }
  }
  for (const name of ['charter.yaml', 'policies.yaml', 'roles.yaml'])
    if (!(name in files)) issues.push({ file: name, path: '', message: 'Required file is missing' });
  if (issues.length) return { ok: false, issues };
  const goalFiles = names.filter(name => name.startsWith('goals/'));
  const result = GovernanceBundle.safeParse({ charter: parsed['charter.yaml'], policies: parsed['policies.yaml'], roles: parsed['roles.yaml'], goals: goalFiles.map(name => parsed[name]) });
  if (!result.success) return { ok: false, issues: result.error.issues.map(issue => ({
    file: issue.path[0] === 'goals' && typeof issue.path[1] === 'number' ? goalFiles[issue.path[1]] ?? 'goals/' : `${String(issue.path[0] ?? 'governance')}.yaml`,
    path: issue.path.map(String).join('.'),
    // Zod messages for unrecognized keys may contain private input; report only a safe code.
    message: issue.code === 'custom' ? issue.message : `Invalid field (${issue.code})`,
  })) };
  result.data.goals.forEach((goal, i) => {
    if (goalFiles[i] !== `goals/${goal.id}.yaml`) issues.push({ file: goalFiles[i]!, path: 'id', message: 'Goal ID must match its filename' });
  });
  return issues.length ? { ok: false, issues } : { ok: true, snapshot: result.data, issues: [] };
}
