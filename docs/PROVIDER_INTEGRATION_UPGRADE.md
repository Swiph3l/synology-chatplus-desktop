# Using services in Chat+ Desktop 1.3

To upgrade from an earlier release, open **Settings → Updates** and choose **Check for updates**. You can leave **Include beta updates** off to receive stable releases only. For a first installation, download the [latest stable release](https://github.com/Swiph3l/synology-chatplus-desktop/releases/latest).

## Find an account or action

In Settings, type a display name to find the account's **Edit** button. You can also search for actions such as **Add service**, **Export saved settings** and **Report a problem**. Use **↓** and **↑** to browse the results. **Enter** moves focus to the control so you can review it before acting. **Escape** clears the results.

## Add or edit a service

1. Open **Settings → Services → Add service**. Search by name or browse **Communication**, **Media and social** or **Custom services**.
2. Choose a provider and a display name. For Mattermost, enter your server address, including any path you normally use to open it.
3. Choose **Add service** in the dialog, then **Save** in Settings. Select the service in the sidebar to open it.

To change an existing service, choose **Edit** beside its name, then **Apply changes → Save**. For a second chat account, add another service and give it a distinct name. Each chat service keeps its own sign-in.

## Copy an external link

When Chat+ asks whether to open a link in your browser, choose **Copy link** to copy the full address. If clipboard access is unavailable, the dialog selects the address so you can copy it manually. Choose **Cancel** to return to the conversation without opening the link.

## Read the sidebar indicators

| Service           | What the indicator means                                                                                                                                                                                                                                   |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Synology ChatPlus | A dot can come from **Chats** or **Teams**. Check both, even if the conversation list is closed. When the latest message is visible and both areas are clear, the dot can disappear without another click.                                                 |
| WhatsApp          | After you link your device, Chat+ can show the notification count reported by WhatsApp Web. Muted or archived chats can fall outside that count.                                                                                                           |
| Messenger         | A dot means Chat+ saw an unread marker on a Facebook Messages thread or received a notification. Open Messenger to see which threads are unread.                                                                                                           |
| Mattermost        | A dot can come from channels, direct or group messages, mentions, or followed threads across teams. To mark the channel you are viewing as read, right-click the service and choose **More… → Mark current channel as read in Mattermost** when available. |
| Discord           | Choose the activity you want to see under **Discord activity indicator** when editing the service. After a disconnect, let the account reconnect before relying on its indicator.                                                                          |

**Mark all as read (local)** clears the indicator in Chat+ for that service. To update the read state on your other devices, use the provider's read controls. If desktop alerts are missing, check **Settings → Notifications → Desktop notifications**, the service's **Allow desktop notifications for this service** option, and your system's notification settings.

## Use Spotify while chatting

Add **Spotify** under **Media and social** and select it in the sidebar. After restarting Chat+ with Spotify selected, choose **Open Spotify Web Player** to load it. Sign in through the Web Player. The account stays in that Chat+ service profile.

On Spotify’s sign-in page, enter the email address linked to your Spotify account and follow the steps Spotify offers. If you choose **Continue with Google**, Chat+ keeps the Spotify form open and explains Google’s browser requirement. Signing in to Spotify separately in your browser creates a browser session. Spotify’s account settings let you manage the login methods linked to your account. [Spotify login methods](https://support.spotify.com/us/article/changing-how-you-log-into-spotify/) · [Google’s secure-browser policy](https://developers.google.com/identity/protocols/oauth2/policies#use-secure-browsers).

The Spotify icon in the bottom bar opens the Mini Player. When the Web Player supplies metadata and transport controls, the panel follows them while another chat is open. **Check media support** tests the installed WebView’s protected AAC capabilities. **Open in browser** opens a separate browser session. **Open Spotify app** appears for a recognized installation.

To hear an available preview, choose **Track preview** in the Mini Player. Paste a link from Spotify’s **Share → Copy song link**, or leave the field empty when the service is already on that track’s page. Choose **Open track preview**, then press **Play** in Spotify. **Open full track** returns to the track in the same service’s Web Player. You can also right-click the Spotify sidebar icon and choose **More → Track preview**, including when the Mini Player is hidden. Spotify controls preview availability and length. [Spotify’s Embed guide](https://developer.spotify.com/documentation/embeds/tutorials/creating-an-embed).

The Mini Player also accepts a single `open.spotify.com/…` link without `https://` or a link wrapped in angle brackets by a chat app. You can paste another link while the first one opens.

To control a separate desktop player on Windows or Linux, enable **Control the Spotify desktop app from this service** on one Spotify service. The Mini Player then follows that app. [Platform playback results and limitations](providers/spotify.md).

## Open TikTok Messages or the full site

Add **TikTok** under **Media and social**, turn on **Enable experimental TikTok**, and choose **Messages** or **Full TikTok**. Save the service and select it in the sidebar. If you see the TikTok start screen after reopening Chat+, choose **Open** to load the site.

Google sign-in requires a separate browser. To sign in to TikTok within Chat+, try TikTok’s QR code or choose the phone, email or username option.

Videos pause by default when you switch away. Return to TikTok and use its playback controls to continue, or turn off **Pause videos when this service is hidden** to allow background playback. Read messages in TikTok itself. Chat+ does not display a TikTok unread badge or send TikTok message notifications. Video playback depends on the system web engine and available codecs. [TikTok start screen](screenshots/desktop-110-tiktok-landing.png).
