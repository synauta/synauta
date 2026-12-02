// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { scheduleConfig } from './scheduled-backup.mjs';
import { isMainModule } from './common.mjs';

const xml = value => String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&apos;');
export function backupJob({label, node, script, config, root, logs, hour, minute}) {
  if (!/^[a-z][a-z0-9._-]+$/.test(label) || ![node,script,config,root,logs].every(value => typeof value === 'string' && isAbsolute(value) && !/[\x00-\x1f]/.test(value)) ||
      !Number.isInteger(hour) || hour < 0 || hour > 23 || !Number.isInteger(minute) || minute < 0 || minute > 59) throw new Error('Invalid job configuration');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${xml(label)}</string>
<key>ProgramArguments</key><array>${[node,script,'run',config].map(value => `<string>${xml(value)}</string>`).join('')}</array>
<key>WorkingDirectory</key><string>${xml(root)}</string>
<key>EnvironmentVariables</key><dict><key>PATH</key><string>/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin</string></dict>
<key>StartCalendarInterval</key><dict><key>Hour</key><integer>${hour}</integer><key>Minute</key><integer>${minute}</integer></dict>
<key>RunAtLoad</key><false/><key>KeepAlive</key><false/>
<key>ProcessType</key><string>Background</string>
<key>StandardOutPath</key><string>${xml(resolve(logs,'scheduled-backup.out.log'))}</string>
<key>StandardErrorPath</key><string>${xml(resolve(logs,'scheduled-backup.err.log'))}</string>
</dict></plist>\n`;
}
if (isMainModule(import.meta.url)) {
  try {
    const {values} = parseArgs({options: {config: {type:'string'}, output: {type:'string'}, node: {type:'string'}, hour: {type:'string',default:'3'}, minute: {type:'string',default:'0'}}});
    if (!values.config || !values.output || !values.node) throw new Error('Missing arguments');
    const settings = await scheduleConfig(values.config);
    const content = backupJob({label: `org.synauta.backup.${settings.project}`, node: values.node,
      script: resolve(dirname(fileURLToPath(import.meta.url)),'scheduled-backup.mjs'), config: settings.file, root: settings.deploymentDirectory,
      logs: settings.backupDirectory, hour: Number(values.hour), minute: Number(values.minute)});
    await writeFile(values.output, content, {flag:'wx',mode:0o600});
    console.info('Backup LaunchAgent prepared. Review the file before loading it; no job was installed or started.');
  } catch { console.error('Backup job preparation failed. Supply --config, --output and an absolute --node path; optional --hour/--minute use the host local timezone. Existing files are preserved.'); process.exitCode=1; }
}
