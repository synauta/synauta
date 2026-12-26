// SPDX-License-Identifier: AGPL-3.0-only
import { useState } from 'react';

export function CopyCommand({command, label}: {command: string; label: string}) {
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');
  return <div className="copy-command">
    <pre className="setup-command"><code>{command}</code></pre>
    <button type="button" onClick={() => {
      if (!navigator.clipboard) {setError('Could not copy. Select and copy the text above.');return;}
      void navigator.clipboard.writeText(command).then(() => {setCopied(true);setError('');}).catch(() => setError('Could not copy. Select and copy the text above.'));
    }}>{copied ? 'Copied' : label}</button>
    {error && <p role="alert" className="error">{error}</p>}
  </div>;
}

export function ConnectorInstall({compact = false}: {compact?: boolean}) {
  if (compact) return <section className="connector-install compact" aria-label="Connector installation">
    <h3>Connect from your agent computer</h3>
    <CopyCommand command="npm install -g synauta@latest" label="Copy install command"/>
    <p className="small-note">macOS or Linux · Node.js 24.22.1+ (24.x) or 26.x · npm. Connect Codex, Claude Code, Hermes, Grok Build or a custom ACP program. Your agent and its ACP support must already be installed.</p>
  </section>;
  const contents = <>
    <p>On the computer where your agents run, install or update the Synauta connector:</p>
    <CopyCommand command="npm install -g synauta@latest" label="Copy install command"/>
    <p>Requires <strong>Node.js 24.22.1+ (24.x) or 26.x</strong> and npm. Check with <code>node -v</code>. Node 26 support requires <strong>Synauta 0.1.0-rc.2 or later</strong>; check with <code>synauta --version</code>.</p>
    <p>Works on macOS and Linux. Windows is not supported directly; see <a href="https://github.com/synauta/synauta/blob/main/docs/agent-setup.md#windows" target="_blank" rel="noreferrer">what you can do on Windows</a>.</p>
    <p>Keep your agents installed and signed in through their normal tools.</p>
    <details><summary>ACP adapter requirements</summary>
      <p>Select <code>codex</code>, <code>claude</code>, <code>hermes</code>, <code>grok</code> or <code>custom</code> in the terminal. Codex uses <code>codex-acp</code>; Claude Code uses <code>claude-agent-acp</code>. Hermes uses its own <code>hermes acp</code> command and can select an existing profile. The Hermes preset requires Synauta 0.1.0-rc.3 or later on the client and server. Grok Build uses its own <code>grok agent stdio</code> command and requires Synauta 0.4.5 or later on both.</p>
      <p>Confirm the executable, arguments and working directory. The display name is only a label; it does not select an account or profile. You can connect multiple agents, including more than one of the same type.</p>
      <p>Follow the official <a href="https://github.com/agentclientprotocol/codex-acp" target="_blank" rel="noreferrer">Codex ACP instructions</a>, <a href="https://github.com/agentclientprotocol/claude-agent-acp" target="_blank" rel="noreferrer">Claude Code ACP instructions</a> or <a href="https://hermes-agent.nousresearch.com/docs/user-guide/features/acp" target="_blank" rel="noreferrer">Hermes ACP instructions</a>. Synauta does not install or replace your agents.</p>
    </details>
    <a href="https://github.com/synauta/synauta/blob/main/docs/agent-setup.md" target="_blank" rel="noreferrer">Full connection guide</a>
  </>;
  return <section className="connector-install" aria-label="Install the connector">{contents}</section>;
}
