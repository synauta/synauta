// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { resolve } from 'node:path';
export const POSTGRES_IMAGE = 'postgres:18.7-bookworm@sha256:e742a2668255221388004f3a42b6150a2103f5054ab3a4a93ae9e4f01e551c35';
export function restoreVolume(config, project) {
  const db=config.services?.database; const volume=config.volumes?.['postgres-data'];
  const mounts=db?.volumes; const expected=`${project}_postgres-data`;
  if (!db || db.image!==POSTGRES_IMAGE || db.entrypoint || db.command || db.volumes_from || db.privileged || db.ports?.length) throw new Error('Restore requires the standard isolated PostgreSQL service');
  if (!Array.isArray(mounts) || mounts.length!==1 || mounts[0].type!=='volume' || mounts[0].source!=='postgres-data' || mounts[0].target!=='/var/lib/postgresql' || mounts[0].read_only) throw new Error('Restore refuses database bind mounts or alternate storage');
  if (!volume || volume.name!==expected || volume.external || volume.driver_opts || (volume.driver && volume.driver!=='local')) throw new Error('Restore refuses external, renamed or custom-driver database volumes');
  const env=db.environment ?? {};
  if (env.POSTGRES_USER!=='synauta' || env.POSTGRES_DB!=='synauta' || env.POSTGRES_PASSWORD_FILE!=='/run/secrets/database-password' || Object.keys(env).some(key=>!['POSTGRES_USER','POSTGRES_DB','POSTGRES_PASSWORD_FILE'].includes(key))) throw new Error('Restore requires standard PostgreSQL initialization');
  return expected;
}

export function attachmentPath(config, root) {
  const expected = resolve(root,'.local/attachments'); const server=config.services?.server;
  const mounts=(server?.volumes ?? []).filter(mount=>mount.target==='/var/lib/synauta/attachments' || mount.target?.startsWith('/var/lib/synauta/attachments/'));
  if (server?.environment?.ATTACHMENTS_DIR!=='/var/lib/synauta/attachments' || mounts.length!==1 || mounts[0].type!=='bind' || mounts[0].target!=='/var/lib/synauta/attachments' || resolve(mounts[0].source)!==expected || mounts[0].read_only) throw new Error('Operation requires the standard attachment directory and bind mount');
  return expected;
}
export function verifyRunningAttachments(container, expected) {
  const mounts=(container.Mounts ?? []).filter(mount=>mount.Destination==='/var/lib/synauta/attachments' || mount.Destination?.startsWith('/var/lib/synauta/attachments/'));
  if (!container.Config?.Env?.includes('ATTACHMENTS_DIR=/var/lib/synauta/attachments') || mounts.length!==1 || mounts[0].Type!=='bind' || mounts[0].Destination!=='/var/lib/synauta/attachments' || resolve(mounts[0].Source)!==expected || !mounts[0].RW) throw new Error('Running attachment storage differs from the backup directory');
}
