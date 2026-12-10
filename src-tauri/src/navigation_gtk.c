#include <webkit2/webkit2.h>
#include <string.h>

// WRY 0.57 installs a destination chooser that silently accepts its default
// path. It runs before later handlers and stops the signal. Replace only the
// destination handlers already attached to this new, owned download instance.
void chatplus_claim_gtk_download(WebKitDownload *download) {
    guint signal = g_signal_lookup("decide-destination", WEBKIT_TYPE_DOWNLOAD);
    gulong handler;
    while ((handler = g_signal_handler_find(download, G_SIGNAL_MATCH_ID | G_SIGNAL_MATCH_UNBLOCKED,
            signal, 0, NULL, NULL, NULL)) != 0) {
        g_signal_handler_block(download, handler);
    }
}

typedef struct {
    WebKitUserContentManager *manager;
    GWeakRef view;
    char *entry;
    void *state;
    void (*finished)(void *, gboolean);
} FilterInstall;

static void filter_compiled(GObject *store, GAsyncResult *result, gpointer data) {
    FilterInstall *install = data;
    WebKitUserContentFilter *filter = webkit_user_content_filter_store_save_finish(
        WEBKIT_USER_CONTENT_FILTER_STORE(store), result, NULL);
    if (filter) {
        webkit_user_content_manager_add_filter(install->manager, filter);
        webkit_user_content_filter_unref(filter);
    }
    install->finished(install->state, filter != NULL);
    WebKitWebView *view = g_weak_ref_get(&install->view);
    if (view && install->entry && !gtk_widget_in_destruction(GTK_WIDGET(view))) {
        webkit_web_view_load_uri(view, install->entry);
    }
    g_clear_object(&view);
    g_weak_ref_clear(&install->view);
    g_free(install->entry);
    g_object_unref(install->manager);
    g_free(install);
}

// WebKitGTK 4.1 exposes target-frame status at response time. Install a
// WebKit content rule for top-document requests before enabling cross-origin
// frame navigation, so unauthorized requests cannot send a body or referrer.
void chatplus_install_gtk_navigation(WebKitWebView *view, const char *path, const char *name,
    const char *rules, const char *entry, void *state, void (*finished)(void *, gboolean)) {
    // Older engines lack the top-document content rule type. Keep their
    // strict action-time provider allowlist with no external prompt.
    if (webkit_get_major_version() == 2 && webkit_get_minor_version() < 50) {
        finished(state, FALSE);
        if (entry) webkit_web_view_load_uri(view, entry);
        return;
    }
    FilterInstall *install = g_new0(FilterInstall, 1);
    g_weak_ref_init(&install->view, view);
    install->entry = g_strdup(entry);
    install->manager = g_object_ref(webkit_web_view_get_user_content_manager(view));
    install->state = state;
    install->finished = finished;
    WebKitUserContentFilterStore *store = webkit_user_content_filter_store_new(path);
    GBytes *bytes = g_bytes_new(rules, strlen(rules));
    webkit_user_content_filter_store_save(store, name, bytes, NULL, filter_compiled, install);
    g_bytes_unref(bytes);
    g_object_unref(store);
}
