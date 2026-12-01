import { useEffect, useState } from 'react';
import type { RunnerInfo } from '@synauta/contracts';
import { api, errorText } from './api.js';
type Runner = RunnerInfo;
export function RunnerSettings({ changed }: { changed: () => Promise<void> }) {
  const [runners, setRunners] = useState<Runner[]>([]);
  const [name, setName] = useState('');
  const [credential, setCredential] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [runnerId, setRunnerId] = useState('');
  const [adapter, setAdapter] = useState('claude-agent');
  const [instance, setInstance] = useState('');
  const [model, setModel] = useState('');
  const [provider, setProvider] = useState('local');
  async function refresh() {
    const next = await api<Runner[]>('/v1/runners');
    setRunners(next);
    setRunnerId(
      (current) => current || next.find((r) => r.status === 'active')?.id || '',
    );
  }
  useEffect(() => {
    void refresh().catch((e) => setError(errorText(e)));
  }, []);
  async function action(fn: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await fn();
      await refresh();
      await changed();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="settings-form">
      <h3>Runners</h3>
      <p className="small-note">
        A runner connects one of your machines to Synauta. Agent logins, model
        credentials and repository paths stay on that machine.
      </p>
      {runners.map((r) => (
        <div className="runner-card" key={r.id}>
          <strong>{r.name}</strong>
          <span>
            {r.status === 'revoked'
              ? 'Revoked'
              : r.online
                ? 'Online'
                : 'Offline'}
          </span>
          <small className="mono">{r.id}</small>
          {r.status === 'active' && (
            <div>
              <button
                className="text-button"
                disabled={busy}
                onClick={() =>
                  void action(async () => {
                    const result = await api<{ credential: string }>(
                      `/v1/runners/${r.id}/rotate`,
                      'POST',
                      {},
                    );
                    setCredential(result.credential);
                  })
                }
              >
                Rotate credential
              </button>
              <button
                className="text-button danger"
                disabled={busy}
                onClick={() => {
                  if (
                    window.confirm(
                      'Revoke this runner and stop its active work?',
                    )
                  )
                    void action(async () => {
                      await api(`/v1/runners/${r.id}/revoke`, 'POST', {});
                    });
                }}
              >
                Revoke runner
              </button>
            </div>
          )}
        </div>
      ))}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void action(async () => {
            const result = await api<{ credential: string }>(
              '/v1/runners',
              'POST',
              { name },
            );
            setCredential(result.credential);
            setName('');
          });
        }}
      >
        <label>
          Runner name
          <input
            required
            maxLength={100}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="My laptop"
          />
        </label>
        <button className="primary" disabled={busy}>
          Create runner
        </button>
      </form>
      {credential && (
        <div className="notice">
          <p>
            Save this credential in a private file on the runner. It is shown
            only now. After rotation, the previous credential expires in two
            minutes.
          </p>
          <input
            aria-label="New runner credential"
            type="password"
            readOnly
            value={credential}
          />
          <button
            className="text-button"
            onClick={() => void navigator.clipboard.writeText(credential)}
          >
            Copy credential
          </button>
          <button className="text-button" onClick={() => setCredential('')}>
            Dismiss
          </button>
        </div>
      )}
      <h3>Register a runner participant</h3>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void action(async () => {
            await api('/v1/models', 'POST', {
              name: instance,
              kind: adapter === 'openai-compatible' ? 'model' : 'agent',
              adapter,
              executionTarget: 'runner:' + runnerId,
              providerRef: provider,
              model,
            });
            setInstance('');
            setModel('');
          });
        }}
      >
        <label>
          Display name
          <input
            required
            maxLength={100}
            value={instance}
            onChange={(e) => setInstance(e.target.value)}
            placeholder="Code reviewer on my laptop"
          />
        </label>
        <label>
          Runner
          <select
            required
            value={runnerId}
            onChange={(e) => setRunnerId(e.target.value)}
          >
            <option value="">Select a runner</option>
            {runners
              .filter((r) => r.status === 'active')
              .map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
          </select>
        </label>
        <label>
          Participant type
          <select value={adapter} onChange={(e) => setAdapter(e.target.value)}>
            <option value="claude-agent">Claude Agent</option>
            <option value="codex">Codex Agent</option>
            <option value="openai-compatible">
              Model through a local gateway
            </option>
          </select>
        </label>
        <label>
          Model identifier
          <input
            required
            value={model}
            onChange={(e) => setModel(e.target.value)}
          />
        </label>
        <label>
          Local connection name
          <input
            required
            pattern="[a-z][a-z0-9_-]{0,63}"
            value={provider}
            onChange={(e) => setProvider(e.target.value)}
          />
        </label>
        <p className="small-note">
          Add the registered participant ID to the runner configuration.
          Repository agents inspect committed snapshots only. They cannot edit
          or commit repository files.
        </p>
        <button className="primary" disabled={busy || !runnerId}>
          Register participant
        </button>
      </form>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </div>
  );
}
