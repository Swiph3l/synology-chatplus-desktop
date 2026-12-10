#import <WebKit/WebKit.h>
#import <AppKit/AppKit.h>
#import <objc/runtime.h>
#include <stdint.h>
#include <stdbool.h>

extern bool chatplus_wk_download_allowed(void *, const char *);
extern void chatplus_wk_attachment_error(void *, const char *);
extern bool chatplus_wk_download_status(void *, uint8_t, const char *);
extern char *chatplus_wk_download_name(const char *);
extern char *chatplus_wk_download_title(void *);
extern void chatplus_wk_free_name(char *);
extern void chatplus_wk_drop_session(void *);

// Forward ordinary navigation to WRY. Only an authorized browser download
// acquires its own delegate, destination sheet and terminal callbacks.
@interface ChatPlusNavigationDelegate : NSObject <WKNavigationDelegate, WKUIDelegate>
@property(nonatomic, weak) id<WKNavigationDelegate> downstream;
@property(nonatomic, weak) id<WKUIDelegate> downstreamUI;
@property(nonatomic) uintptr_t identity;
@property(nonatomic) void *session;
@end

@interface ChatPlusDownload : NSObject <WKDownloadDelegate>
@property(nonatomic, strong) ChatPlusNavigationDelegate *owner;
@property(nonatomic, weak) NSWindow *window;
@property(nonatomic, copy) NSURL *destination;
@property(nonatomic) BOOL terminal;
@end

static NSMutableSet<NSString *> *reservedNames(void) {
    static NSMutableSet *names;
    if (!names) names = [NSMutableSet new];
    return names;
}

static BOOL available(NSURL *url) {
    return url.isFileURL && ![NSFileManager.defaultManager fileExistsAtPath:url.path]
        && ![reservedNames() containsObject:url.URLByStandardizingPath.path.lowercaseString];
}

@implementation ChatPlusDownload
- (void)finish:(uint8_t)state {
    if (self.terminal) return;
    self.terminal = YES;
    if (self.destination)
        [reservedNames() removeObject:self.destination.URLByStandardizingPath.path.lowercaseString];
    chatplus_wk_download_status(self.owner.session, state, self.destination.path.UTF8String);
}
- (void)dealloc {
    if (_destination && !_terminal)
        [reservedNames() removeObject:_destination.URLByStandardizingPath.path.lowercaseString];
}
- (void)download:(WKDownload *)download willPerformHTTPRedirection:(NSHTTPURLResponse *)response
    newRequest:(NSURLRequest *)request decisionHandler:(void (^)(WKDownloadRedirectPolicy))handler {
    BOOL allowed = chatplus_wk_download_allowed(self.owner.session, request.URL.absoluteString.UTF8String);
    if (!allowed) [self finish:4];
    handler(allowed ? WKDownloadRedirectPolicyAllow : WKDownloadRedirectPolicyCancel);
}
- (void)download:(WKDownload *)download decideDestinationUsingResponse:(NSURLResponse *)response
    suggestedFilename:(NSString *)filename completionHandler:(void (^)(NSURL *))handler {
    if (!self.window || self.window.attachedSheet || reservedNames().count >= 32 ||
        !chatplus_wk_download_status(self.owner.session, 0, NULL) ||
        ([response isKindOfClass:NSHTTPURLResponse.class] && ((NSHTTPURLResponse *)response).statusCode >= 400)) {
        [self finish:4];
        handler(nil);
        return;
    }
    char *name = chatplus_wk_download_name(filename.UTF8String);
    NSString *suggested = name ? [NSString stringWithUTF8String:name] : nil;
    if (name) chatplus_wk_free_name(name);
    if (!suggested.length) {
        [self finish:4];
        handler(nil);
        return;
    }
    NSSavePanel *panel = [NSSavePanel savePanel];
    char *title = chatplus_wk_download_title(self.owner.session);
    if (title) {
        panel.title = [NSString stringWithUTF8String:title];
        chatplus_wk_free_name(title);
    }
    NSURL *directory = [NSFileManager.defaultManager URLsForDirectory:NSDownloadsDirectory
        inDomains:NSUserDomainMask].firstObject;
    if (directory) {
        panel.directoryURL = directory;
        NSString *stem = suggested.stringByDeletingPathExtension, *ext = suggested.pathExtension;
        for (unsigned index = 1; index < 10000 &&
             !available([directory URLByAppendingPathComponent:suggested]); index++) {
            suggested = [NSString stringWithFormat:@"%@ (%u)", stem, index];
            if (ext.length) suggested = [suggested stringByAppendingPathExtension:ext];
        }
    }
    panel.nameFieldStringValue = suggested;
    [panel beginSheetModalForWindow:self.window completionHandler:^(NSModalResponse result) {
        if (result != NSModalResponseOK || !chatplus_wk_download_status(self.owner.session, 0, NULL)) {
            [self finish:3];
            handler(nil);
            return;
        }
        // WKDownload requires a new file. Never delete or rename a chosen file.
        NSURL *chosen = panel.URL;
        if (!available(chosen) || self.terminal) {
            [self finish:4];
            handler(nil);
            return;
        }
        self.destination = chosen;
        [reservedNames() addObject:chosen.URLByStandardizingPath.path.lowercaseString];
        chatplus_wk_download_status(self.owner.session, 1, chosen.path.UTF8String);
        handler(chosen);
    }];
}
- (void)downloadDidFinish:(WKDownload *)download { [self finish:self.destination ? 2 : 4]; }
- (void)download:(WKDownload *)download didFailWithError:(NSError *)error resumeData:(NSData *)resumeData {
    [self finish:[error.domain isEqualToString:NSURLErrorDomain] && error.code == NSURLErrorCancelled ? 3 : 4];
}
@end

static _Thread_local uintptr_t currentIdentity;
static _Thread_local unsigned currentAction;

unsigned chatplus_wk_action(uintptr_t identity) {
    return currentIdentity == identity ? currentAction : 0;
}

@implementation ChatPlusNavigationDelegate
- (void)dealloc { if (_session) chatplus_wk_drop_session(_session); }
- (void)attachDownload:(WKDownload *)download view:(WKWebView *)view {
    static char key;
    ChatPlusDownload *transfer = [ChatPlusDownload new];
    transfer.owner = self;
    transfer.window = view.window;
    objc_setAssociatedObject(download, &key, transfer, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    download.delegate = transfer;
}
- (void)webView:(WKWebView *)view navigationAction:(WKNavigationAction *)action
    didBecomeDownload:(WKDownload *)download { [self attachDownload:download view:view]; }
- (void)webView:(WKWebView *)view navigationResponse:(WKNavigationResponse *)response
    didBecomeDownload:(WKDownload *)download { [self attachDownload:download view:view]; }
- (void)webView:(WKWebView *)view decidePolicyForNavigationResponse:(WKNavigationResponse *)response
    decisionHandler:(void (^)(WKNavigationResponsePolicy))handler {
    NSURLResponse *data = response.response;
    NSHTTPURLResponse *http = [data isKindOfClass:NSHTTPURLResponse.class] ? (NSHTTPURLResponse *)data : nil;
    NSString *disposition = [[http valueForHTTPHeaderField:@"Content-Disposition"] componentsSeparatedByString:@";"].firstObject;
    BOOL attachment = [disposition.lowercaseString isEqualToString:@"attachment"];
    if (response.isForMainFrame && (attachment || !response.canShowMIMEType)) {
        BOOL allowed = http.statusCode < 400 && chatplus_wk_download_allowed(self.session, data.URL.absoluteString.UTF8String);
        if (!allowed) chatplus_wk_download_status(self.session, 4, NULL);
        handler(allowed ? WKNavigationResponsePolicyDownload : WKNavigationResponsePolicyCancel);
        return;
    }
    if (response.isForMainFrame && http.statusCode >= 400)
        chatplus_wk_attachment_error(self.session, data.URL.absoluteString.UTF8String);
    if ([self.downstream respondsToSelector:_cmd])
        [self.downstream webView:view decidePolicyForNavigationResponse:response decisionHandler:handler];
    else
        handler(WKNavigationResponsePolicyAllow);
}
- (BOOL)respondsToSelector:(SEL)selector {
    return [super respondsToSelector:selector] || [self.downstream respondsToSelector:selector]
        || [self.downstreamUI respondsToSelector:selector];
}
- (id)forwardingTargetForSelector:(SEL)selector {
    if ([self.downstream respondsToSelector:selector]) return self.downstream;
    return self.downstreamUI;
}
- (WKWebView *)webView:(WKWebView *)webView createWebViewWithConfiguration:(WKWebViewConfiguration *)configuration
    forNavigationAction:(WKNavigationAction *)action windowFeatures:(WKWindowFeatures *)features {
    // WebKit can request a WindowProxy directly, including an initial blank
    // popup. Check the original caller again at the actual creation boundary.
    if (!action.sourceFrame.isMainFrame || action.targetFrame) return nil;
    return [self.downstreamUI webView:webView createWebViewWithConfiguration:configuration
        forNavigationAction:action windowFeatures:features];
}
- (void)webView:(WKWebView *)webView decidePolicyForNavigationAction:(WKNavigationAction *)action
    decisionHandler:(void (^)(WKNavigationActionPolicy))handler {
    id<WKNavigationDelegate> original = self.downstream;
    if (!original || !action.request.URL ||
        (!action.targetFrame && !action.sourceFrame.isMainFrame)) {
        handler(WKNavigationActionPolicyCancel);
        return;
    }
    if (action.shouldPerformDownload) {
        BOOL source = action.sourceFrame.isMainFrame && chatplus_wk_download_allowed(
            self.session, action.sourceFrame.request.URL.absoluteString.UTF8String);
        NSURL *target = action.request.URL;
        BOOL allowed = source && ([target.scheme isEqualToString:@"data"] ||
            chatplus_wk_download_allowed(self.session, target.absoluteString.UTF8String));
        if (!allowed) chatplus_wk_download_status(self.session, 4, NULL);
        handler(allowed ? WKNavigationActionPolicyDownload : WKNavigationActionPolicyCancel);
        return;
    }
    uintptr_t previousIdentity = currentIdentity;
    unsigned previousAction = currentAction;
    currentIdentity = self.identity;
    if (!action.targetFrame)
        currentAction = 3; // Request for a related window
    else if (!action.targetFrame.isMainFrame)
        currentAction = 2; // Includes nested frames
    else
        currentAction = 1; // Main document
    if (action.sourceFrame.isMainFrame && action.navigationType == WKNavigationTypeLinkActivated)
        currentAction |= 4;
    @try {
        [original webView:webView decidePolicyForNavigationAction:action decisionHandler:handler];
    } @finally {
        currentIdentity = previousIdentity;
        currentAction = previousAction;
    }
}
@end

void chatplus_install_wk_navigation(WKWebView *view, uintptr_t identity, void *session) {
    static char key;
    ChatPlusNavigationDelegate *delegate = [ChatPlusNavigationDelegate new];
    delegate.downstream = view.navigationDelegate;
    delegate.downstreamUI = view.UIDelegate;
    delegate.identity = identity;
    delegate.session = session;
    objc_setAssociatedObject(view, &key, delegate, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    view.navigationDelegate = delegate;
    view.UIDelegate = delegate;
}
