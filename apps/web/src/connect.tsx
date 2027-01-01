// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
// Adding agents and reconnecting a computer are the same step: run `connect URL`
// on that computer and approve it in the browser from the link it prints.
import { useEffect, useState } from 'react';
import { api } from './api.js';
import { ConnectorInstall, CopyCommand } from './connector-install.js';

export const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
export function connectCommand(connector: string, origin: string) { return `${connector} connect ${quote(origin)}`; }
export function ConnectComputer({replaces = null, connector: initial = 'synauta', origin = window.location.origin}: {replaces?: {id: string; name: string} | null; connector?: string; origin?: string}) {
  const [connector, setConnector] = useState(initial);
  useEffect(() => { void api<{command: string}>('/v1/connector').then(value => setConnector(value.command), () => {}); }, []);
  return <div className="settings-form pairing-flow">
    {replaces ? <p>Connect <strong>{replaces.name}</strong> again. The agents you choose again keep their places in your rooms; the ones you leave out stop working in rooms.</p>
      : <p>Add the agents you already use on one computer: Claude Code, Codex, Hermes, Grok Build or another ACP program. Their accounts, tools, permissions and billing stay with them.</p>}
    <h3>1. On that computer, install or update the connector</h3>
    {connector === 'synauta' ? <ConnectorInstall/> : <p>This trial server uses the candidate connector <code>{connector}</code>. Install it as described for the trial.</p>}
    <h3>2. Run this command in a terminal on that computer</h3>
    <CopyCommand command={connectCommand(connector, origin)} label="Copy connect command"/>
    <p className="small-note">{replaces ? <>Choose <strong>reconnect</strong> to reuse the agents and settings saved on that computer.</> : <>Run it from your working folder. Enter the numbers of the agents or Hermes profiles you want. Repeat a number to add another agent.</>}</p>
    <h3>3. Approve the computer in your browser</h3>
    <p>The command prints a link. Open it in a browser where you are signed in, on this computer or your phone, check the fingerprint and approve.{replaces && <> Choose <strong>Reconnects {replaces.name}</strong> there.</>} No code to copy.</p>
  </div>;
}
