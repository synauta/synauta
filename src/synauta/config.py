# SPDX-License-Identifier: Apache-2.0
"""Dependency-free validation of the Synauta v1 configuration format."""
import re

_ID = re.compile(r"[a-z0-9][a-z0-9_-]{0,63}\Z", re.ASCII)


def _identifier(value):
    return isinstance(value, str) and _ID.fullmatch(value) is not None


def create_config(name, goal=""):
    """Create a configuration; raise ValueError for invalid inputs."""
    config = {"schemaVersion": 1, "name": name, "goal": goal, "agents": []}
    errors = validate_config(config)
    if errors:
        raise ValueError("; ".join(errors))
    return config


def validate_config(config):
    """Return errors, or an empty list when a JSON object is valid."""
    errors = []
    if not isinstance(config, dict):
        return ["config must be an object"]
    for key in sorted(set(config) - {"schemaVersion", "name", "goal", "agents"}):
        errors.append(f"unknown field: {key}")
    if isinstance(config.get("schemaVersion"), bool) or config.get("schemaVersion") != 1:
        errors.append("schemaVersion must be 1")
    if not _identifier(config.get("name")):
        errors.append("name must be 1-64 lowercase letters, digits, underscores or hyphens, starting with a letter or digit")
    if not isinstance(config.get("goal"), str):
        errors.append("goal must be a string")
    agents = config.get("agents")
    if not isinstance(agents, list):
        errors.append("agents must be an array")
        return errors
    seen = set()
    for index, agent in enumerate(agents):
        prefix = f"agents[{index}]"
        if not isinstance(agent, dict):
            errors.append(f"{prefix} must be an object")
            continue
        for key in sorted(set(agent) - {"id", "command", "role"}):
            errors.append(f"{prefix}: unknown field: {key}")
        identifier = agent.get("id")
        if not _identifier(identifier):
            errors.append(f"{prefix}.id must follow the same identifier rules as name")
        elif identifier in seen:
            errors.append(f"{prefix}.id is duplicated: {identifier}")
        else:
            seen.add(identifier)
        command = agent.get("command")
        if not isinstance(command, list) or not command or not all(isinstance(arg, str) for arg in command) or not command[0].strip():
            errors.append(f"{prefix}.command must be a nonempty string array with a nonblank executable")
        if "role" in agent and (not isinstance(agent["role"], str) or not agent["role"].strip()):
            errors.append(f"{prefix}.role must be a nonblank string")
    return errors
