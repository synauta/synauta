# SPDX-License-Identifier: Apache-2.0
"""Shared project configuration for independent AI agents."""
from .config import create_config, validate_config

__version__ = "0.1.0a1"
__all__ = ["create_config", "validate_config", "__version__"]
