// SPDX-License-Identifier: AGPL-3.0-only
import { useState } from 'react';

export function CopyCommand({command, label}: {command: string; label: string}) {
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');
  return <div className="copy-command">
    <pre className="setup-command"><code>{command}</code></pre>
    <button type="button" onClick={() => {
      if (!navigator.clipboard) {setError('Could not copy. Select and copy the command above.');return;}
      void navigator.clipboard.writeText(command).then(() => {setCopied(true);setError('');}).catch(() => setError('Could not copy. Select and copy the command above.'));
    }}>{copied ? 'Copied' : label}</button>
    {error && <p role="alert" className="error">{error}</p>}
  </div>;
}

export function ConnectorInstall({compact = false}: {compact?: boolean}) {
  if (compact) return <section className="connector-install compact" aria-label="Connector installation">
    <h3>Connect from your agent computer</h3>
    <CopyCommand command="npm install -g synauta@latest" label="Copy install command"/>
    <p className="small-note">macOS or Linux · Node.js 24.22.1+ (24.x) or 26.x · npm. Node 26 needs Synauta 0.1.0-rc.2+. Your agent and its ACP adapter must already be installed.</p>
  </section>;
  const contents = <>
    <p>On the computer where your agents run, install or update the Synauta connector:</p>
    <CopyCommand command="npm install -g synauta@latest" label="Copy install command"/>
    <p>Requires <strong>Node.js 24.22.1+ (24.x) or 26.x</strong> and npm. Check with <code>node -v</code>. Node 26 support requires <strong>Synauta 0.1.0-rc.2 or later</strong>; check with <code>synauta --version</code>.</p>
    <p>The setup wizard supports macOS and Linux. Keep your agents installed and signed in through their normal tools.</p>
    <details><summary>ACP adapter requirements</summary>
      <p>Each selected agent also needs an installed ACP adapter. The connector looks for <code>codex-acp</code> for Codex or <code>claude-agent-acp</code> for Claude Code. A custom ACP program can be selected by its executable path.</p>
      <p>Follow the official <a href="https://github.com/agentclientprotocol/codex-acp" target="_blank" rel="noreferrer">Codex ACP instructions</a> or <a href="https://github.com/agentclientprotocol/claude-agent-acp" target="_blank" rel="noreferrer">Claude Code ACP instructions</a>. Synauta does not install or replace your agents.</p>
    </details>
    <a href="https://github.com/synauta/synauta/blob/main/docs/agent-setup.md" target="_blank" rel="noreferrer">Full connection guide</a>
  </>;
  return <section className="connector-install" aria-label="Install the connector">{contents}</section>;
}
