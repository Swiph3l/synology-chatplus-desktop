// Read public WindowServer metadata for the fixture process without capturing the screen.
#import <CoreGraphics/CoreGraphics.h>
#import <AppKit/AppKit.h>
#import <Foundation/Foundation.h>
#import <WebKit/WebKit.h>

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        if (argc == 4 && strcmp(argv[1], "--probe") == 0) {
            NSURL *url = [NSURL URLWithString:[NSString stringWithUTF8String:argv[2]]];
            if (![url.scheme isEqual:@"http"] || ![url.host isEqual:@"127.0.0.1"]) return 1;
            [NSApplication sharedApplication];
            [NSApp setActivationPolicy:NSApplicationActivationPolicyAccessory];
            WKWebViewConfiguration *config = [WKWebViewConfiguration new];
            config.websiteDataStore = [WKWebsiteDataStore nonPersistentDataStore];
            WKWebView *view = [[WKWebView alloc] initWithFrame:NSMakeRect(0, 0, 400, 300) configuration:config];
            if (argv[3][0]) view.customUserAgent = [NSString stringWithUTF8String:argv[3]];
            NSWindow *window = [[NSWindow alloc] initWithContentRect:view.frame styleMask:NSWindowStyleMaskBorderless
                                                            backing:NSBackingStoreBuffered defer:NO];
            window.contentView = view;
            [window orderFront:nil];
            [view loadRequest:[NSURLRequest requestWithURL:url]];
            // Python stops this isolated process when the page POSTs its receipt.
            [[NSRunLoop currentRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:20]];
            [view stopLoading];
            [window orderOut:nil];
            return 1;
        }
        if (argc != 2) return 1;
        int pid = atoi(argv[1]);
        NSArray *windows = CFBridgingRelease(CGWindowListCopyWindowInfo(
            kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements, kCGNullWindowID));
        if (!windows || pid <= 0) return 1;
        NSMutableArray *ids = [NSMutableArray array];
        for (NSDictionary *window in windows) {
            if ([window[(__bridge NSString *)kCGWindowOwnerPID] intValue] != pid) continue;
            CGRect bounds;
            NSDictionary *dimensions = window[(__bridge NSString *)kCGWindowBounds];
            if (CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)dimensions, &bounds)
                && bounds.size.width >= 300 && bounds.size.height >= 200) {
                [ids addObject:window[(__bridge NSString *)kCGWindowNumber]];
            }
        }
        NSString *webkit = [[NSBundle bundleForClass:WKWebView.class] objectForInfoDictionaryKey:@"CFBundleVersion"];
        if (!webkit) return 1;
        NSData *data = [NSJSONSerialization dataWithJSONObject:@{@"windows": ids, @"webKitBuild": webkit}
                                                       options:0 error:nil];
        if (!data) return 1;
        [[NSFileHandle fileHandleWithStandardOutput] writeData:data];
    }
    return 0;
}
