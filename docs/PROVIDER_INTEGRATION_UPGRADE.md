# Using services in Chat+ Desktop 1.1

This guide covers the 1.1 preview, `1.1.0-alpha.2`. To try the preview from an existing installation, open **Settings → Updates**, enable **Include beta updates**, then choose **Save** and **Check for updates**. For a first installation, find the preview and stable installers on the [releases page](https://github.com/Swiph3l/synology-chatplus-desktop/releases).

## Add or edit a service

1. Open **Settings → Services → Add service**. Search by name or browse **Communication**, **Media and social** or **Custom services**.
2. Choose a provider and a display name. For Mattermost, enter your server address, including any path you normally use to open it.
3. Choose **Add service** in the dialog, then **Save** in Settings. Select the service in the sidebar to open it.

To change an existing service, choose **Edit** beside its name, then **Apply changes → Save**. For a second chat account, add another service and give it a distinct name. Each chat service keeps its own sign-in.

## Read the sidebar indicators

| Service    | What the indicator means                                                                                                                                                                                                                                   |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| WhatsApp   | After you link your device, Chat+ can show the notification count reported by WhatsApp Web. Muted or archived chats can fall outside that count.                                                                                                           |
| Messenger  | A dot means Chat+ saw an unread marker on a Facebook Messages thread or received a notification. Open Messenger to see which threads are unread.                                                                                                           |
| Mattermost | A dot can come from channels, direct or group messages, mentions, or followed threads across teams. To mark the channel you are viewing as read, right-click the service and choose **More… → Mark current channel as read in Mattermost** when available. |
| Discord    | Choose the activity you want to see under **Discord activity indicator** when editing the service. After a disconnect, let the account reconnect before relying on its indicator.                                                                          |

**Mark all as read (local)** clears the indicator in Chat+ for that service. To update the read state on your other devices, use the provider's read controls. If desktop alerts are missing, check **Settings → Notifications → Desktop notifications**, the service's **Allow desktop notifications for this service** option, and your system's notification settings.

## Use Spotify while chatting

Add **Spotify** under **Media and social**. Select it in the sidebar and choose **Open Spotify Web Player** to play music in your browser. **Open Spotify app** appears when Chat+ recognizes a compatible installation. Playback uses the account signed in to that browser or app.

To control a compatible desktop player on Windows or Linux, edit one Spotify service and enable **Control the Spotify desktop app from this service**. Keep **Show the Spotify Mini Player** enabled. Start a track in the Spotify desktop app, then select the Spotify icon in the bottom bar of Chat+. The panel shows the track information and controls that the active player makes available. You can switch back to a chat while listening. On macOS, use the Web Player. [Spotify launcher screenshot](screenshots/desktop-110-spotify-landing.png).

## Open TikTok Messages or the full site

Add **TikTok** under **Media and social**, turn on **Enable experimental TikTok**, and choose **Messages** or **Full TikTok**. Save the service and select it in the sidebar. If you see the TikTok start screen after reopening Chat+, choose **Open** to load the site.

Turn on **Pause videos when this service is hidden** if you want videos to pause when you switch away. Return to TikTok and use its playback controls to continue. Read messages in TikTok itself. Chat+ does not display a TikTok unread badge or send TikTok message notifications. Video playback depends on the system web engine and available codecs. [TikTok start screen](screenshots/desktop-110-tiktok-landing.png).
