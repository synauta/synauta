# Synauta

**Collective Autonomy for AI Agents**

Independent agents. Shared goals.

Synauta is an early-stage project for lightweight, vendor-neutral AI agent collaboration. This first alpha provides a working foundation: **initialize a shared project configuration and validate it before using it in your own tooling**.

The Python and JavaScript packages implement the same configuration format independently and have no runtime dependencies. Choose either installation method; both provide the `synauta` command.

## Install the alpha

Python 3.10 or newer, in a virtual environment:

```bash
python -m pip install synauta==0.1.0a1
```

Node.js 20 or newer, without a global install:

```bash
npx synauta@0.1.0-alpha.1 --help
```

Or install the Node.js CLI globally:

```bash
npm install -g synauta@0.1.0-alpha.1
```

## Create and check a project

```bash
synauta init my-project --name my-project --goal "Review and improve the documentation"
synauta validate my-project/synauta.json
synauta validate my-project/synauta.json --json
```

`init` creates the directory if needed and writes `synauta.json`. It refuses to replace an existing file, including a symlink. A generated project starts with an empty agent list. Edit that list to describe the agents you intend to use:

```json
{
  "schemaVersion": 1,
  "name": "my-project",
  "goal": "Review and improve the documentation",
  "agents": [
    { "id": "reviewer", "command": ["my-agent", "--mode", "review"], "role": "Review proposed changes" }
  ]
}
```

The configuration requires `schemaVersion`, `name`, `goal`, and `agents`. Project names and unique agent IDs use 1–64 lowercase letters, digits, underscores, or hyphens and start with a letter or digit. Each agent needs an `id` and a nonempty `command` array of strings; its first element must be a nonblank executable name. `role` is optional and must be a nonblank string when present. Unknown fields are rejected to catch misspellings. An empty goal or agent list is valid while planning a project.

`validate` checks the format and duplicate agent IDs. It does not check whether executables are installed or run any commands. Exit codes are `0` for a valid configuration, `1` for configuration errors, and `2` for file, JSON, or command-line errors. `--json` emits a `{ "valid": ..., "errors": [...] }` result for file validation.

## Library APIs

Python:

```python
from synauta import create_config, validate_config

config = create_config("my-project", "Review the documentation")
assert validate_config(config) == []
```

JavaScript (ES modules):

```javascript
import { createConfig, validateConfig } from 'synauta';

const config = createConfig('my-project', 'Review the documentation');
console.log(validateConfig(config)); // []
```

## Current scope

This is an alpha configuration utility. Agent execution, multi-agent discussion, scheduling, model integrations, and cloud hosting are not implemented. Configuration and API details may change before a stable release. The CLI works locally and makes no network requests.

## Development

```bash
PYTHONPATH=src python -m unittest discover -s tests -p 'test_*.py'
npm test
```

## License

Apache License 2.0. See [LICENSE](../LICENSE).

## License

The Python configuration package and retained JavaScript configuration utilities use Apache-2.0. Python distributions include their own Apache license and notices. They do not include the AGPL server, runner, ACP integration or product test suite.
