// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Integrations Synauta still runs. Retiring one means removing it from this list:
 * its templates and room seats stay, so past messages keep their author, but they
 * report `retired`, cannot be enabled, added to a room or dispatched, and the web
 * stops listing them. Removing their data is a separate, explicit operator step.
 */
export const SUPPORTED_ADAPTERS: readonly string[] = ['external-agent'];
export const isSupportedAdapter = (adapter: unknown) => SUPPORTED_ADAPTERS.includes(String(adapter));
/** SQL condition that a template (by table alias) uses a supported integration. */
export const supportedSql = (alias: string) => `${alias}.adapter IN (${SUPPORTED_ADAPTERS.map(a => `'${a}'`).join(',')})`;
