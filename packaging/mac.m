#import <Cocoa/Cocoa.h>

@interface Launcher : NSObject <NSApplicationDelegate>
@property(nonatomic, strong) NSStatusItem *item;
@property(nonatomic, strong) NSMenuItem *status;
@property(nonatomic, strong) NSMenuItem *releases;
@property(nonatomic, strong) NSTask *task;
@property(nonatomic, strong) NSMutableString *buffer;
@end

@implementation Launcher
- (void)fail:(NSString *)reason {
    NSAlert *alert = [NSAlert new];
    alert.messageText = @"无法连接 Codex 输入预测";
    alert.informativeText = reason;
    [NSApp activateIgnoringOtherApps:YES];
    [alert runModal];
    [NSApp terminate:nil];
}
- (void)openReleases:(id)sender {
    [[NSWorkspace sharedWorkspace] openURL:[NSURL URLWithString:@"https://github.com/XMQSVIP/codex-input-prediction/releases"]];
}
- (void)receive:(NSString *)text {
    [self.buffer appendString:text];
    NSRange end;
    while ((end = [self.buffer rangeOfString:@"\n"]).location != NSNotFound) {
        NSString *line = [self.buffer substringToIndex:end.location];
        [self.buffer deleteCharactersInRange:NSMakeRange(0, NSMaxRange(end))];
        NSDictionary *states = @{@"ready": @"已连接 · 优先使用增强模式",
                                 @"enhanced": @"最近一次 · 增强模式",
                                 @"fallback": @"最近一次 · 普通模式 5.3",
                                 @"disabled": @"最近一次 · 供应商已关闭预测",
                                 @"waiting": @"尚未连接 · 请检查桌面版本"};
        if (states[line]) {
            self.status.title = states[line];
            self.item.button.toolTip = states[line];
        }
        if ([line isEqual:@"update"]) {
            self.releases.title = @"有新版本 · 打开下载页…";
            self.item.button.title = @"预测 ↑";
        }
    }
}
- (void)applicationDidFinishLaunching:(NSNotification *)notification {
    NSString *bundleID = @"com.openai.codex";
    if ([NSRunningApplication runningApplicationsWithBundleIdentifier:bundleID].count) {
        [self fail:@"请先保存工作，等任务完成后按 ⌘Q 完全退出 Codex，再打开输入预测。"];
        return;
    }
    NSBundle *desktop = nil;
    for (NSString *name in @[@"Codex", @"ChatGPT"]) {
        NSBundle *candidate = [NSBundle bundleWithPath:[NSString stringWithFormat:@"/Applications/%@.app", name]];
        if ([candidate.bundleIdentifier isEqual:bundleID]) { desktop = candidate; break; }
    }
    NSURL *location = [[NSWorkspace sharedWorkspace] URLForApplicationWithBundleIdentifier:bundleID];
    if (!desktop && location) desktop = [NSBundle bundleWithURL:location];
    if (!desktop.executablePath) {
        [self fail:@"请先将 Codex 桌面版安装到「应用程序」。"];
        return;
    }
    NSString *node = [desktop.resourcePath stringByAppendingPathComponent:@"node"];
    if (![[NSFileManager defaultManager] isExecutableFileAtPath:node]) {
        [self fail:@"未找到桌面自带的 Node 运行环境，请更新 Codex。"];
        return;
    }
    self.item = [[NSStatusBar systemStatusBar] statusItemWithLength:NSVariableStatusItemLength];
    self.item.button.title = @"预测";
    NSMenu *menu = [NSMenu new];
    self.status = [menu addItemWithTitle:@"正在连接 Codex…" action:nil keyEquivalent:@""];
    [menu addItemWithTitle:@"Tab 填入草稿 · Esc 忽略" action:nil keyEquivalent:@""];
    [menu addItemWithTitle:@"⌘⌥P 开关当前窗口的预测" action:nil keyEquivalent:@""];
    [menu addItemWithTitle:@"每次预测额外消耗模型额度" action:nil keyEquivalent:@""];
    [menu addItem:[NSMenuItem separatorItem]];
    self.releases = [menu addItemWithTitle:@"查看发行版本…" action:@selector(openReleases:) keyEquivalent:@""];
    self.releases.target = self;
    [menu addItemWithTitle:@"退出 Codex 时自动关闭" action:nil keyEquivalent:@""];
    self.item.menu = menu;
    self.task = [NSTask new];
    self.task.executableURL = [NSURL fileURLWithPath:node];
    self.task.arguments = @[[NSBundle.mainBundle pathForResource:@"prediction" ofType:@"mjs"], @"--desktop", desktop.executablePath];
    self.buffer = [NSMutableString new];
    NSPipe *pipe = [NSPipe pipe];
    self.task.standardOutput = pipe;
    self.task.standardError = NSFileHandle.fileHandleWithNullDevice;
    __weak Launcher *owner = self;
    pipe.fileHandleForReading.readabilityHandler = ^(NSFileHandle *file) {
        NSData *data = file.availableData;
        if (!data.length) { file.readabilityHandler = nil; return; }
        NSString *chunk = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
        if (chunk) dispatch_async(dispatch_get_main_queue(), ^{ [owner receive:chunk]; });
    };
    self.task.terminationHandler = ^(NSTask *task) {
        dispatch_async(dispatch_get_main_queue(), ^{
            if (task.terminationStatus) [owner fail:@"请检查 Codex 版本，完全退出桌面后再试。"];
            else [NSApp terminate:nil];
        });
    };
    if (![self.task launchAndReturnError:NULL]) [self fail:@"无法启动桌面运行环境。"];
}
@end
int main(void) {
    @autoreleasepool {
        NSApplication *app = NSApplication.sharedApplication;
        __attribute__((objc_precise_lifetime)) Launcher *delegate = [Launcher new];
        app.delegate = delegate;
        [app run];
    }
    return 0;
}
