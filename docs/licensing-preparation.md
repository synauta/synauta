# Licensing implementation inventory

Status: preparation, not a licence grant or a completed migration. This inventory applies to public source `ce67f31434dbb6af50b833d2e95021bc234d3b5f` and implements the planning portion of [ADR-0007](adr/0007-licensing.md). Existing licence texts remain authoritative until a reviewed change is merged.

## Current files and intended boundary

| Source or artifact | Current state | Rev 2 target and implementation work |
| --- | --- | --- |
| `apps/server`, `apps/web`, `packages/runner` | Private workspace manifests without explicit package licence fields; root Apache-2.0 text | Core and built-in runtime under AGPL-3.0; add package metadata, licence texts, source notices and distribution notices |
| `packages/cli` | Private workspace manifest; imports the runtime | Include in the core runtime boundary; do not describe the combined native runner as an Apache-only integration package |
| `packages/contracts` | Shared protocol/types package without an explicit package licence field | Apache-2.0 integration boundary; verify it remains independently usable and does not import runtime implementations |
| Future adapter SDK | No separately packaged adapter SDK exists | Define and test the independently usable interface before claiming an Apache-licensed SDK artifact exists |
| `js`, `src/synauta`, existing configuration alphas | Existing Apache-2.0 configuration code and published metadata | Preserve existing grants/notices; identify new runtime dispatch separately from the legacy configuration implementation |
| `scripts/package-runner.mjs` | Copies only root `LICENSE` and its licence metadata into the private candidate | Package all applicable component licences and notices; validate actual tarball contents and manifest together |
| Container and compiled web assets | Built artifacts include the current repository implementation | Verify distributed notices and corresponding source/build instructions for the exact release, including the web bundle |
| Third-party SDKs and transitive dependencies | Pinned dependencies, with their own upstream terms | Inventory bundled and separately installed material; retain upstream terms and required notices rather than assigning Synauta's licence to vendor code |

The generic deployment/recovery scripts, tests, documentation, generated migrations and build tooling also need an explicit mapping in the migration. A filename-based blanket replacement is insufficient. The private hosted-operations repository has a separate proprietary boundary; credentials, user content and backups are never licence artifacts.

## Concrete migration sequence

1. Settle the exact AGPL SPDX choice, the copyright holder and the CLA recipient/agreement. `AGPL-3.0-only` and `AGPL-3.0-or-later` represent different choices; the Rev 2 shorthand alone does not choose between them. See the [SPDX only entry](https://spdx.org/licenses/AGPL-3.0-only.html) and [or-later entry](https://spdx.org/licenses/AGPL-3.0-or-later.html).
2. Add a reviewed path-to-licence inventory and corresponding package metadata. Preserve prior notices and any required Apache attribution in derivatives; see [Apache License 2.0, section 4](https://www.apache.org/licenses/LICENSE-2.0).
3. Add source headers where the file format supports comments, with an explicit inventory for generated or non-comment formats. Use unambiguous [SPDX identifiers](https://spdx.dev/learn/handling-license-info/). Keep third-party notice text separate from project claims.
4. Update the standalone packager and container/web distribution so each resulting artifact carries its applicable licence texts, component notices and source reference. Rebuild twice and inspect the actual artifacts; a correct source-tree header alone does not verify a release.
5. Add CI validation for unmapped files, stale manifest identifiers, missing texts/notices and artifact omissions. Test meaningful failures with a removed notice, mismatched package licence and an unmapped new source file.
6. Enable external-contribution CLA enforcement only after the recipient and exact agreement version are approved. Associate acceptance with the contributor and immutable agreement version, handle bot/co-author cases explicitly, and prevent untrusted PR code from receiving signing credentials or write tokens. Do not treat an assistant review or a passing placeholder check as a signature.
7. Re-run the installed artifact and self-hosting checks, obtain independent-model review, then complete the owner's release decisions. Keep the candidate private until the licence/contribution gate is complete.

No signing service, recipient identity, agreement acceptance, retroactive licence change or legal review is asserted by this document.
