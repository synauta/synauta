# SPDX-License-Identifier: Apache-2.0
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from synauta import create_config, validate_config

ROOT = Path(__file__).resolve().parents[1]
CASES = json.loads((ROOT / "tests/cases.json").read_text())
COMMANDS = [[sys.executable, "-m", "synauta"], ["node", str(ROOT / "js/cli.mjs")]]
ENV = {**os.environ, "PYTHONPATH": str(ROOT / "src")}


class ConfigTests(unittest.TestCase):
    def test_contract_cases(self):
        for case in CASES:
            with self.subTest(case=case["name"]):
                self.assertEqual(not validate_config(case["config"]), case["valid"])

    def test_python_javascript_parity(self):
        if not (ROOT / "js/index.mjs").exists():
            self.skipTest("JavaScript source is distributed separately")
        script = "import {validateConfig} from './js/index.mjs'; import {readFileSync} from 'node:fs'; console.log(JSON.stringify(JSON.parse(readFileSync(0, 'utf8')).map(c => validateConfig(c.config))));"
        result = subprocess.run(["node", "--input-type=module", "-e", script], input=json.dumps(CASES), text=True, capture_output=True, cwd=ROOT, check=True)
        self.assertEqual(json.loads(result.stdout), [validate_config(c["config"]) for c in CASES])

    def test_create_rejects_bad_input(self):
        for name in ["", "Bad Name", "x\n", None]:
            with self.assertRaises(ValueError):
                create_config(name)


class CliTests(unittest.TestCase):
    def run_cli(self, command, cwd, *args):
        return subprocess.run([*command, *args], cwd=cwd, env=ENV, capture_output=True, text=True)

    def implementations(self):
        return COMMANDS if (ROOT / "js/cli.mjs").exists() else COMMANDS[:1]

    def test_init_validate_and_no_overwrite(self):
        for command in self.implementations():
            with self.subTest(command=command), tempfile.TemporaryDirectory() as directory:
                result = self.run_cli(command, directory, "init", "Demo Project", "--goal", "共同检查文档")
                self.assertEqual(result.returncode, 0, result.stderr)
                file = Path(directory) / "Demo Project/synauta.json"
                original = file.read_bytes()
                config = json.loads(original)
                self.assertEqual(config["name"], "demo-project")
                self.assertEqual(config["goal"], "共同检查文档")
                for reader in self.implementations():
                    check = self.run_cli(reader, directory, "validate", str(file), "--json")
                    self.assertEqual(check.returncode, 0, check.stderr)
                    self.assertEqual(json.loads(check.stdout), {"valid": True, "errors": []})
                result = self.run_cli(command, directory, "init", "Demo Project")
                self.assertEqual(result.returncode, 2)
                self.assertEqual(file.read_bytes(), original)

    def test_symlink_is_not_overwritten(self):
        for command in self.implementations():
            with self.subTest(command=command), tempfile.TemporaryDirectory() as directory:
                protected = Path(directory) / "protected.txt"
                protected.write_text("original")
                (Path(directory) / "synauta.json").symlink_to(protected)
                self.assertEqual(self.run_cli(command, directory, "init").returncode, 2)
                self.assertEqual(protected.read_text(), "original")

    def test_invalid_name_creates_no_directory(self):
        for command in self.implementations():
            with tempfile.TemporaryDirectory() as directory:
                result = self.run_cli(command, directory, "init", "unused", "--name", "Bad Name")
                self.assertEqual(result.returncode, 2)
                self.assertFalse((Path(directory) / "unused").exists())

    def test_validation_errors_and_read_errors(self):
        for command in self.implementations():
            with tempfile.TemporaryDirectory() as directory:
                file = Path(directory) / "synauta.json"
                for contents, status in [(b'{}', 1), (b'{', 2), (b'NaN', 2), (b'\xff', 2)]:
                    file.write_bytes(contents)
                    result = self.run_cli(command, directory, "validate", "--json")
                    self.assertEqual(result.returncode, status, result.stderr)
                    self.assertFalse(json.loads(result.stdout)["valid"])
                file.unlink()
                result = self.run_cli(command, directory, "validate", "--json")
                self.assertEqual(result.returncode, 2)
                self.assertFalse(json.loads(result.stdout)["valid"])

    def test_validate_does_not_execute_commands(self):
        for command in self.implementations():
            with tempfile.TemporaryDirectory() as directory:
                config = create_config("test")
                config["agents"] = [{"id": "agent", "command": [sys.executable, "-c", "from pathlib import Path; Path('ran').touch()"]}]
                (Path(directory) / "synauta.json").write_text(json.dumps(config))
                self.assertEqual(self.run_cli(command, directory, "validate").returncode, 0)
                self.assertFalse((Path(directory) / "ran").exists())


if __name__ == "__main__":
    unittest.main()
