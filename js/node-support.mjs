// SPDX-License-Identifier: AGPL-3.0-only
export const supportedNodeRange = '^24.22.1 || ^26.0.0';
export const supportedNodeDescription = 'Node.js 24.22.1 or later in the 24.x line, or Node.js 26.x';

export function supportsNodeVersion(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!match) return false;
  const [, major, minor, patch] = match.map(Number);
  return major === 26 || major === 24 && (minor > 22 || minor === 22 && patch >= 1);
}
