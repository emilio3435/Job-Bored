#import <AppKit/AppKit.h>

static void showProblem(NSString *details) {
    [NSApplication sharedApplication];
    [NSApp setActivationPolicy:NSApplicationActivationPolicyRegular];
    [NSApp activateIgnoringOtherApps:YES];
    NSAlert *alert = [[NSAlert alloc] init];
    alert.messageText = @"JobBored couldn’t open";
    alert.informativeText = details;
    [alert runModal];
}

int main(void) {
    @autoreleasepool {
        NSBundle *bundle = [NSBundle mainBundle];
        NSString *preferred = [bundle objectForInfoDictionaryKey:@"JBPreviewLauncher"];
        NSString *sibling = [[[bundle.bundleURL URLByDeletingLastPathComponent]
                             URLByAppendingPathComponent:@"JobBored.command"] path];
        NSString *launcher = [[NSFileManager defaultManager] isExecutableFileAtPath:preferred] ? preferred : sibling;
        if (![[NSFileManager defaultManager] isExecutableFileAtPath:launcher]) {
            showProblem(@"The local JobBored checkout has moved. Rebuild the launcher from its desktop/workflow-launcher folder.");
            return 1;
        }
        NSTask *task = [[NSTask alloc] init];
        task.executableURL = [NSURL fileURLWithPath:@"/bin/bash"];
        task.arguments = @[launcher];
        NSPipe *output = [NSPipe pipe];
        task.standardOutput = output;
        task.standardError = output;
        NSError *error = nil;
        if (![task launchAndReturnError:&error]) {
            showProblem(error.localizedDescription);
            return 1;
        }
        NSData *data = [[output fileHandleForReading] readDataToEndOfFile];
        [task waitUntilExit];
        if (task.terminationStatus != 0) {
            NSString *details = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
            showProblem(details.length ? details : @"Please open JobBored.command to see the startup details.");
        }
        return task.terminationStatus;
    }
}
