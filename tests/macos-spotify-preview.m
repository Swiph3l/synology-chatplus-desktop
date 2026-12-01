// Observe the signed-out public embed in an ephemeral, native WebKit view.
#import <AppKit/AppKit.h>
#import <WebKit/WebKit.h>

static void pump(NSTimeInterval seconds) {
    NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:seconds];
    do {
        NSEvent *event = [NSApp nextEventMatchingMask:NSEventMaskAny untilDate:deadline
                                              inMode:NSDefaultRunLoopMode dequeue:YES];
        if (event) [NSApp sendEvent:event];
        [NSApp updateWindows];
    } while (deadline.timeIntervalSinceNow > 0);
}

static id readPage(WKWebView *view, NSString *expression) {
    __block BOOL done = NO;
    __block id value;
    [view evaluateJavaScript:expression completionHandler:^(id result, NSError *error) {
        value = result;
        done = YES;
    }];
    NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:2];
    while (!done && deadline.timeIntervalSinceNow > 0) pump(0.05);
    return value;
}

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        if (argc != 2) return 1;
        NSURL *entry = [NSURL URLWithString:[NSString stringWithUTF8String:argv[1]]];
        if (![entry.scheme isEqual:@"http"] || ![entry.host isEqual:@"127.0.0.1"] || !entry.port) return 1;
        [NSApplication sharedApplication];
        [NSApp setActivationPolicy:NSApplicationActivationPolicyAccessory];
        [NSApp finishLaunching];
        [NSApp activateIgnoringOtherApps:YES];
        WKWebViewConfiguration *config = [WKWebViewConfiguration new];
        config.websiteDataStore = [WKWebsiteDataStore nonPersistentDataStore];
        // Only the observed public play button geometry and trusted click cross frames.
        // An isolated JS world keeps this observer separate from Spotify's page code.
        NSString *script = [NSString stringWithFormat:
            @"if (location.origin === 'https://open.spotify.com' && location.pathname === '/embed/track/11dFghVXANMlKmJXsNCbNl') {"
             "const parentOrigin='http://127.0.0.1:%@'; const selector='button[data-testid=\"play-pause-button\"]';"
             "for(const [event,type] of [['pointerdown','chatplus-qa-pointer-down'],['keydown','chatplus-qa-key-down']])"
             "addEventListener(event,e=>{if(e.isTrusted)parent.postMessage({type},parentOrigin)},true);"
             "const timer=setInterval(()=>{const b=document.querySelector(selector); if(!b) return; "
             "const r=b.getBoundingClientRect(), x=r.x+r.width/2, y=r.y+r.height/2;"
             "if(r.width && r.height && b.contains(document.elementFromPoint(x,y))) {"
             "if(document.activeElement!==b)b.focus({preventScroll:true});"
             "parent.postMessage({type:'chatplus-qa-play-point',x,y},parentOrigin);}},250);"
             "addEventListener('click',e=>{if(e.isTrusted && e.target.closest?.(selector)){clearInterval(timer);"
             "parent.postMessage({type:'chatplus-qa-trusted-click'},parentOrigin);}},true);}", entry.port];
        [config.userContentController addUserScript:[[WKUserScript alloc]
            initWithSource:script injectionTime:WKUserScriptInjectionTimeAtDocumentEnd forMainFrameOnly:NO
            inContentWorld:WKContentWorld.defaultClientWorld]];
        WKWebView *view = [[WKWebView alloc] initWithFrame:NSMakeRect(0,0,660,420) configuration:config];
        NSWindow *window = [[NSWindow alloc] initWithContentRect:view.frame styleMask:NSWindowStyleMaskTitled
                                                        backing:NSBackingStoreBuffered defer:NO];
        window.contentView = view;
        [window makeKeyAndOrderFront:nil];
        [window makeFirstResponder:view];
        [view loadRequest:[NSURLRequest requestWithURL:entry]];
        BOOL clicked = NO;
        BOOL keySent = NO;
        BOOL attemptedAccessiblePress = NO;
        BOOL accessiblePress = NO;
        NSPoint screenPoint = NSZeroPoint;
        NSString *hitView = nil;
        __block BOOL nativePlaying = NO;
        NSDate *clickedAt = nil;
        NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:30];
        while (deadline.timeIntervalSinceNow > 0) {
            pump(0.35);
            if (!clicked) {
                NSArray *p = readPage(view, @"typeof point !== 'undefined' ? point : null");
                if (![p isKindOfClass:NSArray.class] || p.count != 2) continue;
                NSPoint local = NSMakePoint([p[0] doubleValue], [p[1] doubleValue]);
                if (!view.isFlipped) local.y = NSHeight(view.bounds) - local.y;
                if (!NSPointInRect(local, view.bounds)) continue;
                NSPoint at = [view convertPoint:local toView:nil];
                screenPoint = [window convertPointToScreen:at];
                NSView *target = [view hitTest:[view convertPoint:local toView:view.superview]];
                if (!target) continue;
                hitView = NSStringFromClass(target.class);
                for (NSNumber *type in @[@(NSEventTypeMouseMoved), @(NSEventTypeLeftMouseDown), @(NSEventTypeLeftMouseUp)]) {
                    NSEvent *event = [NSEvent mouseEventWithType:type.unsignedIntegerValue location:at modifierFlags:0
                        timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:window.windowNumber
                        context:nil eventNumber:1 clickCount:1 pressure:type.unsignedIntegerValue == NSEventTypeLeftMouseDown ? 1 : 0];
                    if (type.unsignedIntegerValue == NSEventTypeMouseMoved) [target mouseMoved:event];
                    if (type.unsignedIntegerValue == NSEventTypeLeftMouseDown) [target mouseDown:event];
                    if (type.unsignedIntegerValue == NSEventTypeLeftMouseUp) [target mouseUp:event];
                    pump(0.05);
                }
                clicked = YES;
                clickedAt = [NSDate date];
                deadline = [NSDate dateWithTimeIntervalSinceNow:12];
            }
            if (!keySent && clickedAt.timeIntervalSinceNow < -2 &&
                ![readPage(view, @"observation.trustedClick || observation.started") boolValue]) {
                for (NSNumber *type in @[@(NSEventTypeKeyDown), @(NSEventTypeKeyUp)]) {
                    NSEvent *event = [NSEvent keyEventWithType:type.unsignedIntegerValue location:NSZeroPoint modifierFlags:0
                        timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:window.windowNumber context:nil
                        characters:@" " charactersIgnoringModifiers:@" " isARepeat:NO keyCode:49];
                    [NSApp sendEvent:event];
                    pump(0.05);
                }
                keySent = YES;
            }
            if (!attemptedAccessiblePress && clickedAt.timeIntervalSinceNow < -5 &&
                ![readPage(view, @"observation.trustedClick || observation.started") boolValue]) {
                // Limit the accessibility request to this app's own WebKit button.
                id element = [view accessibilityHitTest:screenPoint];
                for (int i = 0; element && i < 8; i++) {
                    if ([element respondsToSelector:@selector(accessibilityRole)] &&
                        [[element accessibilityRole] isEqual:NSAccessibilityButtonRole]) {
                        if ([element respondsToSelector:@selector(accessibilityPerformPress)])
                            accessiblePress = [element accessibilityPerformPress];
                        break;
                    }
                    if (![element respondsToSelector:@selector(accessibilityParent)]) break;
                    element = [element accessibilityParent];
                }
                attemptedAccessiblePress = YES;
            }
            [view requestMediaPlaybackStateWithCompletionHandler:^(WKMediaPlaybackState state) {
                if (state == WKMediaPlaybackStatePlaying) nativePlaying = YES;
            }];
            if (nativePlaying && [readPage(view, @"observation.lastMs - observation.firstMs >= 1500") boolValue]) break;
        }
        NSDictionary *page = readPage(view, @"typeof observation !== 'undefined' ? observation : {}");
        NSMutableDictionary *report = [page isKindOfClass:NSDictionary.class] ? [page mutableCopy] : [NSMutableDictionary new];
        report[@"nativeClickSent"] = @(clicked);
        report[@"nativeKeySent"] = @(keySent);
        report[@"accessibilityPressed"] = @(accessiblePress);
        report[@"keyWindow"] = @(window.isKeyWindow);
        if (hitView) report[@"nativeHitView"] = hitView;
        report[@"wkPlaying"] = @(nativePlaying);
        report[@"webKitBuild"] = [[NSBundle bundleForClass:WKWebView.class] objectForInfoDictionaryKey:@"CFBundleVersion"];
        NSData *data = [NSJSONSerialization dataWithJSONObject:report options:0 error:nil];
        if (!data) return 1;
        [[NSFileHandle fileHandleWithStandardOutput] writeData:data];
        [view stopLoading];
        [window orderOut:nil];
    }
    return 0;
}
