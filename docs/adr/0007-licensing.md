# ADR-0007: Target licensing and contribution boundary

Status: accepted in the owner-approved Rev 2 specification; implementation and agreement review are pending.

The target split is AGPL-3.0 for the server, web interface, runner and built-in adapters; Apache-2.0 for independently usable adapter SDK and protocol integration packages; and proprietary licensing for the private hosted-operations repository. External contributions require an approved Contributor License Agreement granting the designated recipient the required commercial relicensing rights. Brand policy is separate from source licensing.

Before release, add the applicable per-package licence texts, SPDX source headers, notices, clear README guidance and automated checks. Select the CLA recipient and have the agreement reviewed before enabling external signing or accepting a contribution under it. Automated checks must report pending agreement review truthfully.

The currently published configuration alphas and previously distributed Apache-2.0 source retain their existing notices. This ADR records the desired future boundary; it does not retroactively replace those licences or represent completed legal review. The standalone installer remains private until this release gate and the owner's publication decision are complete.

Do not introduce hard-coded hosted endpoints or deployment barriers as a substitute for licensing. Public single-owner installations must remain technically usable.
