// SPDX-License-Identifier: Apache-2.0
// Browser-safe constants; importing them does not load the API schema generator.
export const DEFAULT_ROOM_LIMITS = Object.freeze({
  maxAttachmentMb: 20, maxRunSeconds: 3600, maxInputTokens: 200000, maxOutputTokens: 16000,
  maxFollowups: 3, maxInvocations: 32, maxChainSeconds: 14400, maxChainCostUsd: 2
});
