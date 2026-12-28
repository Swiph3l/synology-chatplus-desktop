# Chat+ Desktop documentation

## Using Chat+ Desktop

- [Download and install Chat+](../README.md#download) for Windows, macOS or Linux.
- [Use services in Chat+ Desktop 1.3](PROVIDER_INTEGRATION_UPGRADE.md) to add a chat account, copy links, understand unread indicators, control Spotify or open TikTok.
- [Report a problem](../README.md#reporting-bugs) with the app or a service.

## Build and contribute

Start with [Development](DEVELOPMENT.md) to run Chat+ from source. Read [Architecture](ARCHITECTURE.md) before changing native state, provider sessions or IPC boundaries.

| Guide                                       | Contents                                                             |
| ------------------------------------------- | -------------------------------------------------------------------- |
| [Development](DEVELOPMENT.md)               | Prerequisites, local setup, commands and source layout               |
| [Testing](TESTING.md)                       | Automated checks, regression suites and test fixtures                |
| [Performance](PERFORMANCE.md)               | Runtime profiles, platform capabilities and process measurements     |
| [Platforms](PLATFORMS.md)                   | Target status, capability limits, installation and native acceptance |
| [Windows acceptance](WINDOWS_ACCEPTANCE.md) | Reusable native and authenticated-provider test checklist            |
| [Contributing](../CONTRIBUTING.md)          | Review, coding and contribution conventions                          |

## Understand the application

| Guide                                                                  | Contents                                                              |
| ---------------------------------------------------------------------- | --------------------------------------------------------------------- |
| [Architecture](ARCHITECTURE.md)                                        | State ownership, storage, sessions and trust boundaries               |
| [Service startup](SERVICE_STARTUP.md)                                  | Sequential background loading and lifecycle guards                    |
| [Providers](PROVIDERS.md)                                              | Supported origins, capabilities and adding an integration             |
| [Provider integration report](maintainers/PROVIDER_INTEGRATION_1_1.md) | Maintainer reference for source reviews, licensing and 1.1 validation |
| [Native integration APIs](maintainers/ALPHA_4_NATIVE_INTEGRATIONS.md)  | Client APIs, reference implementations and media runtime tradeoffs    |
| [Notifications and unread](NOTIFICATIONS.md)                           | Arrival, read proof, permissions and native delivery                  |
| [Theming](THEMING.md)                                                  | Shell design system, provider theme bootstrap and checks              |
| [Links and downloads](LINKS_AND_DOWNLOADS.md)                          | Navigation confirmation and authenticated file transfers              |

## Maintain and release

The [alpha.4 acceptance report](maintainers/ALPHA_4_ACCEPTANCE.md) includes the
local results, platform limits, branch review and account-based acceptance checklist.

| Guide                                     | Contents                                                  |
| ----------------------------------------- | --------------------------------------------------------- |
| [Dependency policy](DEPENDENCY_POLICY.md) | Compatibility, audit gates and target-specific exceptions |
| [Updater](UPDATER.md)                     | Release selection, transport and installation lifecycle   |
| [Signing updates](UPDATER_SIGNING.md)     | Key setup, build modes and package verification           |
| [Release checklist](RELEASE_CHECKLIST.md) | Candidate validation, packaging and publication           |
| [Licensing](LICENSING.md)                 | Project license and third-party distribution obligations  |
| [Screenshots](screenshots/README.md)      | Asset provenance and capture conventions                  |
| [Security](../SECURITY.md)                | Trust boundaries and vulnerability reporting              |

## Documentation conventions

Keep these guides current with the code. Explain behavior, constraints and
reproducible steps using paths relative to the repository root. Use synthetic
accounts and public example URLs.

Put change-specific validation in the PR and user-facing changes in
[CHANGELOG.md](../CHANGELOG.md). Keep local session notes, raw logs, build receipts,
machine-specific paths and account test records outside the source checkout.
Do not commit credentials, provider profiles or private screenshots.
