# Code signing policy

## Current status

The [v0.6.1 Windows downloads](https://github.com/Muri2333/23-PDF/releases/tag/v0.6.1) are **unsigned**, including the MSI, Setup EXE and portable EXE. The [v0.6.0](https://github.com/Muri2333/23-PDF/releases/tag/v0.6.0) and [v0.5.0](https://github.com/Muri2333/23-PDF/releases/tag/v0.5.0) downloads were also unsigned. A matching checksum alone does not authenticate a publisher.

As of 2026-12-19, 23-PDF has no code signing certificate. The SignPath Foundation declined the initial application. The project may apply again as community adoption grows.

## Planned signing process

If a future application succeeds, the release notes will identify the signing service and certificate publisher after the signatures have been verified.

The proposed committer, reviewer of external contributions and signing approver is [Muri2333](https://github.com/Muri2333). Repository and signing access require multifactor authentication before signing begins. The maintainer reviews the source, release tag, build origin and requested files before manually approving each signing request. Report suspected misuse through the [security reporting process](../SECURITY.md).

The planned scope covers the desktop executable, PDF worker, Windows Installer package, Setup EXE and portable EXE. Third-party programs and libraries retain their own signing status. Each signed release will identify its publisher and link to this policy. Never ignore a publisher mismatch or a failed signature check.

## Privacy

23-PDF processes documents and OCR on the local computer. The editor does not upload documents or send usage analytics. Signing concerns release binaries only. Do not include private documents in public issues or build artifacts.

## Proposed release checklist for maintainers

1. Confirm [Foundation eligibility](https://signpath.org/terms.html), roles and MFA. After acceptance, connect the [GitHub build integration](https://docs.signpath.io/trusted-build-systems/github) to this repository and restrict signing to reviewed release tags. Require manual approval in SignPath.
2. Review and validate the proposed `windows-app` and `windows-packages` ZIP configurations in SignPath. Check version matching with a test policy before requesting production signatures.
3. Restrict the GitHub environment `signpath` to protected release tags. Configure `SIGNPATH_API_TOKEN` as an environment secret with submission rights only. Set environment variables `SIGNPATH_ORGANIZATION_ID`, `SIGNPATH_PROJECT_SLUG`, `SIGNPATH_POLICY_SLUG` and `SIGNPATH_CERT_SHA256`. Obtain the 64 hexadecimal characters of the signing certificate fingerprint independently from the approved provider. Review any certificate rotation before changing this value.
4. After the signing workflow has been reviewed, published and configured, set the repository variable `SIGNPATH_ENABLED` to `true`. Manually run the workflow on a new reviewed tag matching `v<package.json version>`. The local `npm run dist` command still builds unsigned development packages.
5. Review both requests. First sign the two application executables, then package them and sign the three distribution files. The workflow checks signatures, timestamps and the expected certificate and generates checksums after signing. It does not publish a release.
6. Test the final candidate on a clean Windows system, including the installed and portable executables and the worker. Check installation, upgrades, removal and OCR. Distribute only the verified candidate with its source archive, checksums, matching source tag and a **Code signing policy** link in the release notes. Never upload intermediate artifacts or reuse the unsigned build's update metadata.
