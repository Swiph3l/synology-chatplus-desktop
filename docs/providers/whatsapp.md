# WhatsApp Web

Chat+ opens the official linked-device page in the configured service's persistent profile. Pairing, account unlinking, message decryption and sending stay inside WhatsApp. Each configured account has its own WebView2 or WebKitGTK data directory, or its own macOS 14+ WebKit data store. [Session lifecycle](../SERVICE_STARTUP.md)

## What the badge measures

The badge follows the localized notification-attention count in WhatsApp's publisher title. Muted, archived or locked chats can fall outside this scope. The parser accepts the canonical number for the page locale, including a leading left-to-right or right-to-left mark. A truncated count such as `99+`, an unknown title, a loading list or an offline browser gives unknown evidence.

After a positive count, the same ready chat list can report zero while the web client stays on its home screen. This covers a title update after reading on a phone. An initial zero after relinking or replacing the list requires a visible recognized message wrapper. Zero makes no assertion about individual conversations or server read receipts.

Observers follow the publisher title, chat list, message pane and their visibility ancestors. A structural observer rebinds them on replacement. Typing, preview text edits and unrelated class changes do not request new snapshots. Network transitions, page restoration and resizing resample the current document. Native notification delivery, deduplication, background startup and resource policy use the shared Chat+ engines. Accounts started on demand receive page evidence only once loaded.

## Notification clicks and multimedia

The originating account and retained provider click callback determine navigation where the platform supports activation. Exact chat routing requires the provider's callback to still be available. Dismissal and local read-all affect Chat+ state. [Notification and platform matrix](../PROVIDER_COMPATIBILITY.md)

File selection, HTML drag-and-drop and clipboard paste use the provider's browser gestures. Windows supports the shared managed download flow. WebKitGTK clipboard formats and recording devices need on-device verification. Voice messages depend on the provider exposing the recorder and on microphone consent. Windows WebView2 and macOS WKWebView calling remain unverified in Chat+. Linux calling is unsupported for this integration. whatRust documents WebRTC and browser-engine limitations specific to its Linux builds. [whatRust calling FAQ](https://github.com/karem505/whatRust/blob/681a697008702155e4d3376c1c84ab5989c7de5c/README.md#do-voice-messages-voice-calls-and-video-calls-work-in-whatrust)

## Upstream review and attribution

All implementation in this change was written independently. No upstream code or assets were incorporated.

- **whatRust**, commit `681a697008702155e4d3376c1c84ab5989c7de5c`, MIT, copyright 2026 Karem. Reviewed `src-tauri/src/{unread,sessions,window,notify,memory,clipboard}.rs`, `src-tauri/resources/{bridge,integration,media}.js`, `src-tauri/tauri.conf.json` and `settings-ui/shell.js`. Its tests identify direction-marked titles and its bridge describes replacement of the title node. Chat+ validates the complete localized title, adapts observation to the live document and keeps its existing notification and profile ownership. Native clipboard reads, media API overrides, polling and fallback notifications were excluded. [Source](https://github.com/karem505/whatRust/tree/681a697008702155e4d3376c1c84ab5989c7de5c) · [License](https://github.com/karem505/whatRust/blob/681a697008702155e4d3376c1c84ab5989c7de5c/LICENSE)
- **WhatsApp-Web-Wrapper**, commit `c46e1f8fe4fef4a7381fcb5b8e3fe5b663bea173`, MIT, copyright 2026 Adriano Paonessa. Reviewed `src-tauri/src/{lib,window}.rs` and `src-tauri/tauri.conf.json` for tray behavior, callbacks and media permission handling. Chat+ keeps the runtime's identity and media consent. [Source](https://github.com/adrianopaonessa/WhatsApp-Web-Wrapper/tree/c46e1f8fe4fef4a7381fcb5b8e3fe5b663bea173) · [License](https://github.com/adrianopaonessa/WhatsApp-Web-Wrapper/blob/c46e1f8fe4fef4a7381fcb5b8e3fe5b663bea173/LICENSE)
- **Ferdium recipes**, commit `d606edecc575a08a22f05d8f6113e8906e3d1012` and PR 760 head `f71c0bb76f20d5d3609589461d8d9a30473427db`, MIT, copyright 2022 Ferdium Contributors. Reviewed `recipes/whatsapp/{package.json,webview.js,webview-unsafe.js}`. The recipe reads an internal chat database. The PR proposes matching visible names and clicking the first row as a fallback. Neither mechanism can establish a reliable public conversation target. [Recipe](https://github.com/ferdium/ferdium-recipes/tree/d606edecc575a08a22f05d8f6113e8906e3d1012/recipes/whatsapp) · [PR source](https://github.com/ferdium/ferdium-recipes/pull/760/files/f71c0bb76f20d5d3609589461d8d9a30473427db) · [License](https://github.com/ferdium/ferdium-recipes/blob/d606edecc575a08a22f05d8f6113e8906e3d1012/LICENSE.md)

## Verification

The WhatsApp suites use sanitized DOM and bridge fixtures. They exercise login readiness, relinking, separate documents, background title updates, a phone-read transition, offline and online events, page restoration, scoped observation and teardown. On a 128-row fixture, 100 separate batches updating the text and class of a single badge caused 300 selector calls and 300 layout reads on `32f88fd`. The updated adapter made zero of each after initial installation. Both emitted zero additional unread packets. These counts describe the fixture workload. Authenticated pairing, worker notifications, physical suspend, file transfer and two-party media were not exercised in this provider audit.
