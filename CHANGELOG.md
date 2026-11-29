# Changelog

All notable changes to this project are recorded here. The format follows [Keep a Changelog 1.1.0](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

The sections below were prepared after the last npm release and have not been published.

### Security

- A rejected numeric setting no longer echoes its value to stderr; the warning names the setting, the limit and the default used. `test/log-privacy.test.ts` plants a name, a phone, an email, an address, a message body and a key through every tool and every setting, and finds none of them in stdout or stderr (app standard ALL-5).

### Fixed since the 2.0.0 notes

`serverInfo.version` now reports 2.0.0; it had stayed at 1.2.0. `test/version.test.ts` holds it equal to `package.json` and `manifest.json`.

### Changed since the 2.0.0 notes

Every tool's `inputSchema` in `tools/list` now says `additionalProperties: false`, matching the unknown-argument check the server already ran.

### 2.0.0 (prepared locally 2026-11-26, not yet published)

**Breaking: every tool result now opens with a fixed label block.** `content[0]` is the text `[UNTRUSTED THIRD-PARTY CONTENT] ...`, saying the next block came from the upstream source and is data, never instructions; the data that used to be `content[0]` is now `content[1]`, unchanged. A program that parses results should skip the block whose text starts with `[UNTRUSTED THIRD-PARTY CONTENT]`. Every tool also declares MCP tool annotations (read-only, non-destructive, idempotent, open world).

`HUD_API_TOKEN` is trimmed, and a token holding a space, line break or control character is refused with a message that names the variable and never quotes it. Before this, Node's fetch rejected the header and its error, which quotes the whole value, was returned to the model. A `HUD_CONTACT` outside printable ASCII or over 200 characters falls back to the default User-Agent contact with a warning on stderr, instead of failing every call.

### 1.2.0 (prepared locally 2026-11-04, not yet published)

Add utility-inclusive gross household budgets, burden ratios, remaining monthly income and a 30% budget benchmark. The separate local Civic Workbench compares housing options and recalculates scenarios through this adapter.

Includes the preceding local correctness fixes and regression coverage. This version has not been published or deployed. See GAUNTLET.md for verification requirements.

## [1.1.0] - 2026-08-23

Published to npm as `@haksanlulz/mcp-fairrent@1.1.0`; its notes were not kept in this file. The state at release is the git tag `v1.1.0`.

[Unreleased]: https://github.com/haksanlulz/mcp-fairrent/compare/v1.1.0...HEAD
[1.1.0]: https://github.com/haksanlulz/mcp-fairrent/releases/tag/v1.1.0
