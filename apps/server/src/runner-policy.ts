// SPDX-License-Identifier: AGPL-3.0-only
import {RUNNER_POLICY, RUNNER_UPGRADE, RunnerSoftware, runnerCompatibility} from '@synauta/contracts';
import {DomainError} from './errors.js';

export function unsupportedRunner() {
  return new DomainError('runner_unsupported',409,{
    minimumVersion:RUNNER_POLICY.minimumVersion, protocol:RUNNER_POLICY.protocol, message:RUNNER_UPGRADE,
  });
}

// Rows may predate enforcement. Never renew a lease or replay a claim on the
// strength of a credential alone, even during a rolling server upgrade.
export function requireRegisteredSoftware(value:unknown) {
  const report=RunnerSoftware.safeParse(value);
  if(!report.success || runnerCompatibility(report.data).status==='unsupported') throw unsupportedRunner();
}
