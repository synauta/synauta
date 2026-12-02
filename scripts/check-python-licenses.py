# SPDX-License-Identifier: AGPL-3.0-only
"""Verify the actual Python distribution boundary after python -m build."""
import pathlib
import tarfile
import zipfile

root = pathlib.Path(__file__).resolve().parent.parent
expected = (root / "src/synauta/LICENSE").read_bytes()
artifacts = list((root / "dist").glob("*.whl")) + list((root / "dist").glob("*.tar.gz"))
if not any(path.suffix == ".whl" for path in artifacts) or not any(path.name.endswith(".tar.gz") for path in artifacts):
    raise SystemExit("Both a wheel and an sdist are required for license verification")
for path in artifacts:
    if path.suffix == ".whl":
        with zipfile.ZipFile(path) as archive:
            files = {name: archive.read(name) for name in archive.namelist() if not name.endswith("/")}
    else:
        with tarfile.open(path) as archive:
            files = {entry.name: archive.extractfile(entry).read() for entry in archive.getmembers() if entry.isfile()}
    licenses = [body for name, body in files.items() if name.endswith("/LICENSE")]
    if not licenses or any(body != expected for body in licenses):
        raise SystemExit(f"Incorrect license text in {path.name}")
    metadata = [body for name, body in files.items() if name.endswith(("/METADATA", "/PKG-INFO"))]
    if not metadata or any(b"License-Expression: Apache-2.0" not in body for body in metadata):
        raise SystemExit(f"Incorrect license metadata in {path.name}")
    for name, body in files.items():
        if name.endswith((".js", ".mjs", ".cjs", ".ts", ".tsx")):
            raise SystemExit(f"Unexpected product source in {path.name}: {name}")
        if name.endswith(".py") and not body.startswith(b"# SPDX-License-Identifier: Apache-2.0\n"):
            raise SystemExit(f"Non-Apache Python source in {path.name}: {name}")
    print(f"{path.name}: Apache metadata, texts and source inventory verified")
