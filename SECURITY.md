# Reporting a security concern

Please use [GitHub private vulnerability reporting](https://github.com/Muri2333/23-PDF/security/advisories/new) for a suspected vulnerability. Keep details out of public issues and pull requests. If the private form is unavailable, open an issue asking for a private contact channel without describing the vulnerability.

Include the version, Windows build, package type, steps to reproduce and observed impact. Use a small synthetic document when possible. Do not send original contracts, personal data, private keys, passwords or signing certificates.

## Using 23-PDF

- Use the latest [release](https://github.com/Muri2333/23-PDF/releases/latest) and verify the package checksum. The [Windows signing policy](docs/Code-Signing-Policy-2026-12-19.md) lists the signing status for the current release. A checksum helps detect a changed download and does not authenticate the publisher.
- PDF parsing and OCR run locally in a separate process with the current user's file access. Treat untrusted PDFs with care. Report unexpected file access, process launches or network activity privately.
- Work on a copy of important documents. An unsigned working copy no longer carries the original digital signature. The editor does not verify certificate trust.
- Do not rely on text deletion or cropping to remove confidential information. Use a dedicated redaction workflow before sharing sensitive documents.
