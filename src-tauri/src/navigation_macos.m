#import <WebKit/WebKit.h>
#import <objc/runtime.h>
#include <stdint.h>

// WRY owns the navigation and download delegates. Forward all selectors and
// scope the public frame metadata to this delegate's synchronous policy call.
@interface ChatPlusNavigationDelegate : NSObject <WKNavigationDelegate, WKUIDelegate>
@property(nonatomic, weak) id<WKNavigationDelegate> downstream;
@property(nonatomic, weak) id<WKUIDelegate> downstreamUI;
@property(nonatomic) uintptr_t identity;
@end

static _Thread_local uintptr_t currentIdentity;
static _Thread_local unsigned currentAction;

unsigned chatplus_wk_action(uintptr_t identity) {
    return currentIdentity == identity ? currentAction : 0;
}

@implementation ChatPlusNavigationDelegate
- (BOOL)respondsToSelector:(SEL)selector {
    return [super respondsToSelector:selector] || [self.downstream respondsToSelector:selector]
        || [self.downstreamUI respondsToSelector:selector];
}
- (id)forwardingTargetForSelector:(SEL)selector {
    return [self.downstream respondsToSelector:selector] ? self.downstream : self.downstreamUI;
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

void chatplus_install_wk_navigation(WKWebView *view, uintptr_t identity) {
    static char key;
    ChatPlusNavigationDelegate *delegate = [ChatPlusNavigationDelegate new];
    delegate.downstream = view.navigationDelegate;
    delegate.downstreamUI = view.UIDelegate;
    delegate.identity = identity;
    objc_setAssociatedObject(view, &key, delegate, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    view.navigationDelegate = delegate;
    view.UIDelegate = delegate;
}
