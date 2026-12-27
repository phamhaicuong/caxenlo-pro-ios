/* Caxenlo PRO ULTRA MAX — Native iOS ARM64 Objective-C Application
   - Fullscreen WKWebView -> https://cotuong.zagoo.vn (auto-injects caxenlo_ios_bridge.js)
   - Strict Single-Active-Engine Manager loading 4 embedded ARM64 C++20 .frameworks via dlopen:
     1. PikafishEngine.framework (Co Tuong / Co The, 50.3MB Master NNUE, 6T Lazy SMP)
     2. MaskfishEngine.framework (Co Up Jieqi HNN + Threat Features, 6T Lazy SMP)
     3. ABJChessEngine.framework (Co Up Alternative NNUE, 6T Lazy SMP)
     4. RapfiEngine.framework    (Co Caro 15x15 Full NNUE, 6T)
   - Optional Remote WebSocket UCI Server for 32-128 core PC/VPS expansion */

#import <Foundation/Foundation.h>
#import <QuartzCore/QuartzCore.h>
#import <UIKit/UIKit.h>
#import <WebKit/WebKit.h>
#import <dlfcn.h>

typedef void (*CXOutputCallback)(const char *line, void *ctx);
typedef int  (*CXFnStart)(const char *workDir, CXOutputCallback cb, void *ctx);
typedef void (*CXFnSend)(const char *cmd);
typedef void (*CXFnStopJoin)(void);

typedef struct {
    void *handle;
    CXFnStart start;
    CXFnSend send;
    CXFnStopJoin stopJoin;
} CXLoadedFramework;

/* ============================================================================
 * EngineManager — Strict Single-Active-Engine Lifecycle + Optional Remote UCI
 * ============================================================================ */
@interface CXEngineManager : NSObject <NSURLSessionWebSocketDelegate>
@property (nonatomic, copy) void (^onEngineLine)(NSString *kind, NSString *line);
@property (nonatomic, copy) void (^onEngineStatus)(NSString *kind, NSString *msg);
+ (instancetype)shared;
- (void)switchEngine:(NSString *)kind threads:(NSInteger)threads hashMb:(NSInteger)hashMb;
- (void)sendCommand:(NSString *)cmd;
- (void)setRemoteServer:(NSString *)urlStr;
- (void)shutdownActive;
@end

static void cxNativeLineTrampoline(const char *cStr, void *ctx);

@implementation CXEngineManager {
    dispatch_queue_t _queue;
    NSMutableDictionary<NSString *, NSValue *> *_loadedCache;
    NSString *_activeKind;
    BOOL _hasActive;
    CXLoadedFramework _activeFw;

    NSString *_remoteURL;
    NSURLSession *_wsSession;
    NSURLSessionWebSocketTask *_wsTask;
    BOOL _wsConnected;
}

+ (instancetype)shared {
    static CXEngineManager *inst = nil;
    static dispatch_once_t onceToken;
    dispatch_once(&onceToken, ^{ inst = [[CXEngineManager alloc] init]; });
    return inst;
}

- (instancetype)init {
    self = [super init];
    if (self) {
        _queue = dispatch_queue_create("com.caxenlo.pro.engine", DISPATCH_QUEUE_SERIAL);
        _loadedCache = [NSMutableDictionary dictionary];
        _activeKind = @"none";
        _hasActive = NO;
        _remoteURL = @"";
        _wsConnected = NO;
    }
    return self;
}

- (void)handleNativeCString:(const char *)cStr {
    if (!cStr) return;
    NSString *line = [NSString stringWithUTF8String:cStr];
    if (!line) return;
    NSString *kind = _activeKind ?: @"none";
    dispatch_async(dispatch_get_main_queue(), ^{
        if (self.onEngineLine) self.onEngineLine(kind, line);
    });
}

- (void)emitStatusForKind:(NSString *)kind msg:(NSString *)msg {
    dispatch_async(dispatch_get_main_queue(), ^{
        if (self.onEngineStatus) self.onEngineStatus(kind, msg);
    });
}

- (NSString *)frameworkNameForKind:(NSString *)kind {
    if ([kind isEqualToString:@"pikafish"]) return @"PikafishEngine";
    if ([kind isEqualToString:@"maskfish"]) return @"MaskfishEngine";
    if ([kind isEqualToString:@"abjchess"]) return @"ABJChessEngine";
    if ([kind isEqualToString:@"rapfi"]) return @"RapfiEngine";
    return nil;
}

- (NSString *)bundleWorkDirForKind:(NSString *)kind {
    NSString *res = [[NSBundle mainBundle] resourcePath] ?: @"";
    return [res stringByAppendingPathComponent:[@"BundledEngines/" stringByAppendingString:kind]];
}

- (BOOL)loadFrameworkLocked:(NSString *)kind outFw:(CXLoadedFramework *)outFw {
    NSValue *cached = _loadedCache[kind];
    if (cached) {
        [cached getValue:outFw];
        return YES;
    }
    NSString *fwName = [self frameworkNameForKind:kind];
    NSString *fwRoot = [[NSBundle mainBundle] privateFrameworksPath];
    if (!fwName || !fwRoot) return NO;

    NSString *fullPath = [NSString stringWithFormat:@"%@/%@.framework/%@", fwRoot, fwName, fwName];
    void *h = dlopen(fullPath.UTF8String, RTLD_NOW | RTLD_LOCAL);
    if (!h) {
        const char *err = dlerror();
        NSLog(@"[CaxenloPRO] dlopen %@ failed: %s", fullPath, err ? err : "unknown");
        return NO;
    }
    CXFnStart fnStart = (CXFnStart)dlsym(h, "cx_engine_start");
    CXFnSend fnSend = (CXFnSend)dlsym(h, "cx_engine_send");
    CXFnStopJoin fnStop = (CXFnStopJoin)dlsym(h, "cx_engine_stop_and_join");
    if (!fnStart || !fnSend || !fnStop) {
        NSLog(@"[CaxenloPRO] Missing C ABI symbols in %@", fwName);
        return NO;
    }
    CXLoadedFramework fw = { h, fnStart, fnSend, fnStop };
    _loadedCache[kind] = [NSValue valueWithBytes:&fw objCType:@encode(CXLoadedFramework)];
    *outFw = fw;
    return YES;
}

- (void)stopActiveLocked {
    if (_hasActive && _activeFw.stopJoin) {
        _activeFw.stopJoin();
    }
    _hasActive = NO;
    _activeKind = @"none";
}

- (void)sendRawLocked:(NSString *)line {
    if (!_hasActive || !_activeFw.send || !line.length) return;
    _activeFw.send(line.UTF8String);
}

- (void)bootstrapEngineLocked:(NSString *)kind workDir:(NSString *)workDir threads:(NSInteger)threads hashMb:(NSInteger)hashMb {
    NSInteger t = MAX(1, MIN(6, threads));
    NSInteger h = MAX(16, MIN(1024, hashMb));
    if ([kind isEqualToString:@"rapfi"]) {
        unsigned long long memBytes = (unsigned long long)MAX(64, MIN(512, h)) * 1024ULL * 1024ULL;
        [self sendRawLocked:@"START 15"];
        [self sendRawLocked:[NSString stringWithFormat:@"INFO thread_num %ld", (long)t]];
        [self sendRawLocked:[NSString stringWithFormat:@"INFO max_memory %llu", memBytes]];
        [self sendRawLocked:@"INFO rule 0"];
        [self sendRawLocked:@"INFO ponder 1"];
        [self emitStatusForKind:@"rapfi" msg:[NSString stringWithFormat:@"Rapfi ARM64 %ldT", (long)t]];
        return;
    }
    [self sendRawLocked:@"uci"];
    if ([kind isEqualToString:@"pikafish"]) {
        [self sendRawLocked:[NSString stringWithFormat:@"setoption name EvalFile value %@/pikafish.nnue", workDir]];
        [self sendRawLocked:@"setoption name Move Overhead value 0"];
        [self sendRawLocked:@"setoption name Ponder value true"];
    } else if ([kind isEqualToString:@"maskfish"]) {
        [self sendRawLocked:[NSString stringWithFormat:@"setoption name EvalFile value %@/maskfish.nnue", workDir]];
        [self sendRawLocked:@"setoption name Ponder value true"];
    } else if ([kind isEqualToString:@"abjchess"]) {
        [self sendRawLocked:[NSString stringWithFormat:@"setoption name EvalFile value %@/abjchess.nnue", workDir]];
        [self sendRawLocked:@"setoption name Ponder value true"];
    }
    [self sendRawLocked:[NSString stringWithFormat:@"setoption name Threads value %ld", (long)t]];
    [self sendRawLocked:[NSString stringWithFormat:@"setoption name Hash value %ld", (long)h]];
    [self sendRawLocked:@"isready"];
}

- (void)applyOptionsLocked:(NSString *)kind threads:(NSInteger)threads hashMb:(NSInteger)hashMb {
    NSInteger t = MAX(1, MIN(6, threads));
    NSInteger h = MAX(16, MIN(1024, hashMb));
    if ([kind isEqualToString:@"rapfi"]) {
        unsigned long long memBytes = (unsigned long long)MAX(64, MIN(512, h)) * 1024ULL * 1024ULL;
        [self sendRawLocked:[NSString stringWithFormat:@"INFO thread_num %ld", (long)t]];
        [self sendRawLocked:[NSString stringWithFormat:@"INFO max_memory %llu", memBytes]];
        return;
    }
    [self sendRawLocked:@"stop"];
    [self sendRawLocked:[NSString stringWithFormat:@"setoption name Threads value %ld", (long)t]];
    [self sendRawLocked:[NSString stringWithFormat:@"setoption name Hash value %ld", (long)h]];
    [self sendRawLocked:@"isready"];
}

- (void)switchEngine:(NSString *)kind threads:(NSInteger)threads hashMb:(NSInteger)hashMb {
    NSString *cleanKind = [(kind ?: @"none") lowercaseString];
    dispatch_async(_queue, ^{
        if ([cleanKind isEqualToString:self->_activeKind] && self->_hasActive) {
            [self applyOptionsLocked:cleanKind threads:threads hashMb:hashMb];
            return;
        }
        [self stopActiveLocked];
        if ([cleanKind isEqualToString:@"none"]) {
            [self emitStatusForKind:@"none" msg:@"Chờ vào bàn..."];
            return;
        }
        CXLoadedFramework fw;
        if (![self loadFrameworkLocked:cleanKind outFw:&fw]) {
            [self emitStatusForKind:cleanKind msg:[@"Lỗi nạp " stringByAppendingString:cleanKind]];
            return;
        }
        NSString *workDir = [self bundleWorkDirForKind:cleanKind];
        self->_activeKind = cleanKind;
        self->_activeFw = fw;
        self->_hasActive = YES;

        int ok = fw.start(workDir.UTF8String, cxNativeLineTrampoline, NULL);
        if (!ok) {
            self->_hasActive = NO;
            self->_activeKind = @"none";
            [self emitStatusForKind:cleanKind msg:[@"Lỗi chạy " stringByAppendingString:cleanKind]];
            return;
        }
        [self bootstrapEngineLocked:cleanKind workDir:workDir threads:threads hashMb:hashMb];
    });
}

- (void)sendCommand:(NSString *)cmd {
    if (!cmd.length) return;
    dispatch_async(_queue, ^{
        if (self->_wsConnected && self->_wsTask && ![self->_activeKind isEqualToString:@"rapfi"]) {
            NSURLSessionWebSocketMessage *msg = [[NSURLSessionWebSocketMessage alloc] initWithString:cmd];
            [self->_wsTask sendMessage:msg completionHandler:^(NSError * _Nullable err) { (void)err; }];
            return;
        }
        if (!self->_hasActive) return;
        NSArray<NSString *> *parts = [cmd componentsSeparatedByString:@"\n"];
        for (NSString *raw in parts) {
            NSString *trimmed = [raw stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
            if (trimmed.length) [self sendRawLocked:trimmed];
        }
    });
}

- (void)disconnectRemoteLocked {
    _wsConnected = NO;
    if (_wsTask) {
        [_wsTask cancelWithCloseCode:NSURLSessionWebSocketCloseCodeNormalClosure reason:nil];
        _wsTask = nil;
    }
    if (_wsSession) {
        [_wsSession invalidateAndCancel];
        _wsSession = nil;
    }
}

- (void)receiveRemoteLoop:(NSURLSessionWebSocketTask *)task {
    __weak typeof(self) wself = self;
    [task receiveMessageWithCompletionHandler:^(NSURLSessionWebSocketMessage * _Nullable msg, NSError * _Nullable error) {
        __strong typeof(wself) sself = wself;
        if (!sself) return;
        if (error || !msg) {
            dispatch_async(sself->_queue, ^{
                sself->_wsConnected = NO;
                [sself emitStatusForKind:sself->_activeKind msg:@"Remote UCI ngắt — dùng A16"];
            });
            return;
        }
        if (msg.type == NSURLSessionWebSocketMessageTypeString && msg.string) {
            for (NSString *raw in [msg.string componentsSeparatedByString:@"\n"]) {
                NSString *l = [raw stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
                if (l.length) [sself handleNativeCString:l.UTF8String];
            }
        }
        [sself receiveRemoteLoop:task];
    }];
}

- (void)setRemoteServer:(NSString *)urlStr {
    NSString *trimmed = [(urlStr ?: @"") stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
    dispatch_async(_queue, ^{
        if ([trimmed isEqualToString:self->_remoteURL]) return;
        [self disconnectRemoteLocked];
        self->_remoteURL = trimmed;
        if (!trimmed.length) return;
        NSURL *u = [NSURL URLWithString:trimmed];
        if (!u) return;
        self->_wsSession = [NSURLSession sessionWithConfiguration:[NSURLSessionConfiguration defaultSessionConfiguration] delegate:self delegateQueue:nil];
        self->_wsTask = [self->_wsSession webSocketTaskWithURL:u];
        [self->_wsTask resume];
        [self receiveRemoteLoop:self->_wsTask];
    });
}

- (void)URLSession:(NSURLSession *)session webSocketTask:(NSURLSessionWebSocketTask *)webSocketTask didOpenWithProtocol:(NSString *)protocol {
    dispatch_async(_queue, ^{
        self->_wsConnected = YES;
        [self emitStatusForKind:self->_activeKind msg:@"Remote UCI Connected"];
    });
}

- (void)shutdownActive {
    dispatch_sync(_queue, ^{
        [self disconnectRemoteLocked];
        [self stopActiveLocked];
    });
}

@end

static void cxNativeLineTrampoline(const char *cStr, void *ctx) {
    (void)ctx;
    [[CXEngineManager shared] handleNativeCString:cStr];
}

/* ============================================================================
 * WebViewController — Fullscreen WKWebView + JS Native Bridge
 * ============================================================================ */
@interface CXWebViewController : UIViewController <WKScriptMessageHandler, WKNavigationDelegate, WKUIDelegate>
@end

@implementation CXWebViewController {
    WKWebView *_webView;
    UIView *_loginBar;
}

static NSString *const kSavedUrlKey = @"caxenlo_saved_game_url";
static NSString *const kDefaultUrl  = @"https://cotuong.zagoo.vn";

- (BOOL)prefersStatusBarHidden { return YES; }

- (void)viewDidLoad {
    [super viewDidLoad];
    self.view.backgroundColor = [UIColor blackColor];

    WKWebViewConfiguration *cfg = [[WKWebViewConfiguration alloc] init];
    cfg.allowsInlineMediaPlayback = YES;
    cfg.mediaTypesRequiringUserActionForPlayback = WKAudiovisualMediaTypeNone;
    cfg.websiteDataStore = [WKWebsiteDataStore defaultDataStore];
    cfg.preferences.javaScriptCanOpenWindowsAutomatically = YES;

    WKUserContentController *ucc = [[WKUserContentController alloc] init];
    [ucc addScriptMessageHandler:self name:@"caxenloNative"];

    NSString *jsPath = [[NSBundle mainBundle] pathForResource:@"caxenlo_ios_bridge" ofType:@"js"];
    if (jsPath) {
        NSString *jsCode = [NSString stringWithContentsOfFile:jsPath encoding:NSUTF8StringEncoding error:nil];
        if (jsCode.length) {
            WKUserScript *script = [[WKUserScript alloc] initWithSource:jsCode injectionTime:WKUserScriptInjectionTimeAtDocumentEnd forMainFrameOnly:YES];
            [ucc addUserScript:script];
        }
    }
    cfg.userContentController = ucc;

    _webView = [[WKWebView alloc] initWithFrame:self.view.bounds configuration:cfg];
    _webView.autoresizingMask = UIViewAutoresizingFlexibleWidth | UIViewAutoresizingFlexibleHeight;
    _webView.navigationDelegate = self;
    _webView.UIDelegate = self;
    _webView.scrollView.bounces = NO;
    _webView.scrollView.contentInsetAdjustmentBehavior = UIScrollViewContentInsetAdjustmentNever;
    _webView.customUserAgent = @"Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1";
    [self.view addSubview:_webView];

    /* Floating mini bar shown ONLY on external login pages (id.zalo.me / oauth.zaloapp.com), auto-hidden on zagoo.vn */
    _loginBar = [[UIView alloc] initWithFrame:CGRectMake(12, 48, 220, 34)];
    _loginBar.backgroundColor = [UIColor colorWithRed:0.01 green:0.52 blue:0.78 alpha:0.94];
    _loginBar.layer.cornerRadius = 17;
    _loginBar.hidden = YES;

    UIButton *bBack = [UIButton buttonWithType:UIButtonTypeSystem];
    bBack.frame = CGRectMake(6, 2, 74, 30);
    [bBack setTitle:@"◀ Game" forState:UIControlStateNormal];
    [bBack setTitleColor:[UIColor whiteColor] forState:UIControlStateNormal];
    bBack.titleLabel.font = [UIFont boldSystemFontOfSize:12];
    [bBack addTarget:self action:@selector(onTapBackToGame) forControlEvents:UIControlEventTouchUpInside];
    [_loginBar addSubview:bBack];

    UIButton *bRel = [UIButton buttonWithType:UIButtonTypeSystem];
    bRel.frame = CGRectMake(82, 2, 56, 30);
    [bRel setTitle:@"↻ Tải" forState:UIControlStateNormal];
    [bRel setTitleColor:[UIColor whiteColor] forState:UIControlStateNormal];
    bRel.titleLabel.font = [UIFont boldSystemFontOfSize:12];
    [bRel addTarget:self action:@selector(onTapReload) forControlEvents:UIControlEventTouchUpInside];
    [_loginBar addSubview:bRel];

    UIButton *bUrl = [UIButton buttonWithType:UIButtonTypeSystem];
    bUrl.frame = CGRectMake(140, 2, 74, 30);
    [bUrl setTitle:@"🔗 Link" forState:UIControlStateNormal];
    [bUrl setTitleColor:[UIColor whiteColor] forState:UIControlStateNormal];
    bUrl.titleLabel.font = [UIFont boldSystemFontOfSize:12];
    [bUrl addTarget:self action:@selector(showUrlAlert) forControlEvents:UIControlEventTouchUpInside];
    [_loginBar addSubview:bUrl];
    [self.view addSubview:_loginBar];

    __weak typeof(self) wself = self;
    [CXEngineManager shared].onEngineLine = ^(NSString *kind, NSString *line) {
        [wself deliverToJS:@"__caxenloOnEngineLine" arg1:kind arg2:line];
    };
    [CXEngineManager shared].onEngineStatus = ^(NSString *kind, NSString *msg) {
        [wself deliverToJS:@"__caxenloOnEngineStatus" arg1:kind arg2:msg];
    };

    NSString *saved = [[NSUserDefaults standardUserDefaults] stringForKey:kSavedUrlKey];
    [self loadGameURL:(saved.length ? saved : kDefaultUrl)];
}

- (void)loadGameURL:(NSString *)urlStr {
    NSString *trimmed = [(urlStr ?: @"") stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
    NSURL *u = [NSURL URLWithString:(trimmed.length ? trimmed : kDefaultUrl)];
    if (u) [_webView loadRequest:[NSURLRequest requestWithURL:u]];
}

- (void)deliverToJS:(NSString *)fn arg1:(NSString *)a1 arg2:(NSString *)a2 {
    NSData *data = [NSJSONSerialization dataWithJSONObject:@[a1 ?: @"", a2 ?: @""] options:0 error:nil];
    if (!data) return;
    NSString *json = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
    NSString *js = [NSString stringWithFormat:@"if(window.%@){var _a=%@;window.%@(_a[0],_a[1]);}", fn, json, fn];
    [_webView evaluateJavaScript:js completionHandler:nil];
}

- (void)userContentController:(WKUserContentController *)userContentController didReceiveScriptMessage:(WKScriptMessage *)message {
    if (![message.name isEqualToString:@"caxenloNative"] || ![message.body isKindOfClass:[NSDictionary class]]) return;
    NSDictionary *body = (NSDictionary *)message.body;
    NSString *action = [body[@"action"] isKindOfClass:[NSString class]] ? body[@"action"] : @"";

    if ([action isEqualToString:@"switchEngine"]) {
        NSString *kind = [body[@"kind"] isKindOfClass:[NSString class]] ? body[@"kind"] : @"none";
        NSInteger threads = [body[@"threads"] respondsToSelector:@selector(integerValue)] ? [body[@"threads"] integerValue] : 6;
        NSInteger hashMb = [body[@"hashMb"] respondsToSelector:@selector(integerValue)] ? [body[@"hashMb"] integerValue] : 512;
        [[CXEngineManager shared] switchEngine:kind threads:threads hashMb:hashMb];
    } else if ([action isEqualToString:@"send"]) {
        if ([body[@"cmd"] isKindOfClass:[NSString class]]) {
            [[CXEngineManager shared] sendCommand:body[@"cmd"]];
        }
    } else if ([action isEqualToString:@"setRemote"]) {
        NSString *u = [body[@"url"] isKindOfClass:[NSString class]] ? body[@"url"] : @"";
        [[CXEngineManager shared] setRemoteServer:u];
    } else if ([action isEqualToString:@"openUrlPrompt"]) {
        [self showUrlAlert];
    } else if ([action isEqualToString:@"reload"]) {
        [_webView reload];
    }
}

- (void)showUrlAlert {
    NSString *cur = _webView.URL.absoluteString ?: ([[NSUserDefaults standardUserDefaults] stringForKey:kSavedUrlKey] ?: kDefaultUrl);
    UIAlertController *ac = [UIAlertController alertControllerWithTitle:@"Đường dẫn Game"
                                                                message:@"Dán link cotuong.zagoo.vn (hoặc link có zgsk) để lưu vĩnh viễn:"
                                                         preferredStyle:UIAlertControllerStyleAlert];
    [ac addTextFieldWithConfigurationHandler:^(UITextField *tf) {
        tf.text = cur;
        tf.placeholder = @"https://cotuong.zagoo.vn/...";
        tf.clearButtonMode = UITextFieldViewModeWhileEditing;
        tf.autocapitalizationType = UITextAutocapitalizationTypeNone;
        tf.autocorrectionType = UITextAutocorrectionTypeNo;
    }];
    [ac addAction:[UIAlertAction actionWithTitle:@"Hủy" style:UIAlertActionStyleCancel handler:nil]];
    [ac addAction:[UIAlertAction actionWithTitle:@"Mặc định" style:UIAlertActionStyleDefault handler:^(UIAlertAction *a) {
        [[NSUserDefaults standardUserDefaults] removeObjectForKey:kSavedUrlKey];
        [self loadGameURL:kDefaultUrl];
    }]];
    [ac addAction:[UIAlertAction actionWithTitle:@"Mở & Lưu" style:UIAlertActionStyleDefault handler:^(UIAlertAction *a) {
        NSString *t = [ac.textFields.firstObject.text stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
        if (t.length) {
            [[NSUserDefaults standardUserDefaults] setObject:t forKey:kSavedUrlKey];
            [self loadGameURL:t];
        }
    }]];
    [self presentViewController:ac animated:YES completion:nil];
}

- (void)onTapBackToGame {
    NSString *saved = [[NSUserDefaults standardUserDefaults] stringForKey:kSavedUrlKey];
    [self loadGameURL:(saved.length ? saved : kDefaultUrl)];
}

- (void)onTapReload {
    [_webView reload];
}

- (void)webView:(WKWebView *)webView didFinishNavigation:(WKNavigation *)navigation {
    NSString *host = webView.URL.host.lowercaseString ?: @"";
    _loginBar.hidden = ([host containsString:@"zagoo.vn"]);
}

- (void)webView:(WKWebView *)webView decidePolicyForNavigationAction:(WKNavigationAction *)navigationAction decisionHandler:(void (^)(WKNavigationActionPolicy))decisionHandler {
    NSURL *u = navigationAction.request.URL;
    NSString *sc = u.scheme.lowercaseString ?: @"";
    NSString *host = u.host.lowercaseString ?: @"";
    /* Block zalo:// and zalo.me/zaloapp.com app-handoff universal links so Zalo OAuth stays 100% inside CaxenloPRO WKWebView */
    if (u && ![sc isEqualToString:@"http"] && ![sc isEqualToString:@"https"] && ![sc isEqualToString:@"about"] && ![sc isEqualToString:@"blob"] && ![sc isEqualToString:@"data"]) {
        decisionHandler(WKNavigationActionPolicyCancel);
        return;
    }
    if ([host isEqualToString:@"zalo.me"] || ([host isEqualToString:@"zaloapp.com"] && [u.path hasPrefix:@"/qr/"])) {
        decisionHandler(WKNavigationActionPolicyCancel);
        return;
    }
    _loginBar.hidden = ([host containsString:@"zagoo.vn"]);
    decisionHandler(WKNavigationActionPolicyAllow);
}

- (WKWebView *)webView:(WKWebView *)webView createWebViewWithConfiguration:(WKWebViewConfiguration *)configuration forNavigationAction:(WKNavigationAction *)navigationAction windowFeatures:(WKWindowFeatures *)windowFeatures {
    if (!navigationAction.targetFrame && navigationAction.request.URL) {
        [webView loadRequest:navigationAction.request];
    }
    return nil;
}

- (void)webView:(WKWebView *)webView runJavaScriptAlertPanelWithMessage:(NSString *)message initiatedByFrame:(WKFrameInfo *)frame completionHandler:(void (^)(void))completionHandler {
    UIAlertController *ac = [UIAlertController alertControllerWithTitle:@"Caxenlo PRO" message:message preferredStyle:UIAlertControllerStyleAlert];
    [ac addAction:[UIAlertAction actionWithTitle:@"OK" style:UIAlertActionStyleDefault handler:^(UIAlertAction *a) { completionHandler(); }]];
    [self presentViewController:ac animated:YES completion:nil];
}

- (void)webView:(WKWebView *)webView runJavaScriptConfirmPanelWithMessage:(NSString *)message initiatedByFrame:(WKFrameInfo *)frame completionHandler:(void (^)(BOOL))completionHandler {
    UIAlertController *ac = [UIAlertController alertControllerWithTitle:@"Caxenlo PRO" message:message preferredStyle:UIAlertControllerStyleAlert];
    [ac addAction:[UIAlertAction actionWithTitle:@"Hủy" style:UIAlertActionStyleCancel handler:^(UIAlertAction *a) { completionHandler(NO); }]];
    [ac addAction:[UIAlertAction actionWithTitle:@"OK" style:UIAlertActionStyleDefault handler:^(UIAlertAction *a) { completionHandler(YES); }]];
    [self presentViewController:ac animated:YES completion:nil];
}

- (void)webView:(WKWebView *)webView runJavaScriptTextInputPanelWithPrompt:(NSString *)prompt defaultText:(NSString *)defaultText initiatedByFrame:(WKFrameInfo *)frame completionHandler:(void (^)(NSString * _Nullable))completionHandler {
    UIAlertController *ac = [UIAlertController alertControllerWithTitle:@"Caxenlo PRO" message:prompt preferredStyle:UIAlertControllerStyleAlert];
    [ac addTextFieldWithConfigurationHandler:^(UITextField *tf) {
        tf.text = defaultText ?: @"";
        tf.autocapitalizationType = UITextAutocapitalizationTypeNone;
        tf.autocorrectionType = UITextAutocorrectionTypeNo;
    }];
    [ac addAction:[UIAlertAction actionWithTitle:@"Hủy" style:UIAlertActionStyleCancel handler:^(UIAlertAction *a) { completionHandler(nil); }]];
    [ac addAction:[UIAlertAction actionWithTitle:@"Lưu" style:UIAlertActionStyleDefault handler:^(UIAlertAction *a) { completionHandler(ac.textFields.firstObject.text ?: @""); }]];
    [self presentViewController:ac animated:YES completion:nil];
}

@end

/* ============================================================================
 * AppDelegate & main()
 * ============================================================================ */
@interface CXAppDelegate : UIResponder <UIApplicationDelegate>
@property (nonatomic, strong) UIWindow *window;
@end

@implementation CXAppDelegate

- (BOOL)application:(UIApplication *)application didFinishLaunchingWithOptions:(NSDictionary *)launchOptions {
    application.idleTimerDisabled = YES;
    self.window = [[UIWindow alloc] initWithFrame:[UIScreen mainScreen].bounds];
    self.window.rootViewController = [[CXWebViewController alloc] init];
    [self.window makeKeyAndVisible];
    return YES;
}

- (void)applicationWillTerminate:(UIApplication *)application {
    [[CXEngineManager shared] shutdownActive];
}

@end

int main(int argc, char *argv[]) {
    @autoreleasepool {
        return UIApplicationMain(argc, argv, nil, NSStringFromClass([CXAppDelegate class]));
    }
}
