// Minimal macOS local notification bridge using UserNotifications.framework.
//
// The app only passes bounded opaque identifiers plus generic, non-sensitive presentation text.
// Click/dismiss callbacks come from the OS directly; no URL scheme, file, shell or third-party
// application is ever opened by this bridge. Nothing here requests authorization or registers a
// notification until an explicit production show/request call is made.

#import <Foundation/Foundation.h>
#import <UserNotifications/UserNotifications.h>

typedef void (*HappierNotificationCallback)(const char *identifier, int kind);

static HappierNotificationCallback g_happier_notification_callback = NULL;

@interface HappierNotificationDelegate : NSObject <UNUserNotificationCenterDelegate>
@end

@implementation HappierNotificationDelegate

- (void)userNotificationCenter:(UNUserNotificationCenter *)center
didReceiveNotificationResponse:(UNNotificationResponse *)response
 withCompletionHandler:(void (^)(void))completionHandler {
    NSString *identifier = response.notification.request.identifier;
    int kind = -1;
    if ([response.actionIdentifier isEqualToString:UNNotificationDefaultActionIdentifier]) {
        kind = 0; // click
    } else if ([response.actionIdentifier isEqualToString:UNNotificationDismissActionIdentifier]) {
        kind = 1; // dismiss
    }
    if (kind >= 0 && g_happier_notification_callback != NULL && identifier.length > 0) {
        const char *utf8 = identifier.UTF8String;
        if (utf8 != NULL) {
            g_happier_notification_callback(utf8, kind);
        }
    }
    completionHandler();
}

- (void)userNotificationCenter:(UNUserNotificationCenter *)center
       willPresentNotification:(UNNotification *)notification
         withCompletionHandler:(void (^)(UNNotificationPresentationOptions))completionHandler {
    completionHandler(UNNotificationPresentationOptionBanner |
                      UNNotificationPresentationOptionList |
                      UNNotificationPresentationOptionSound);
}

@end

static HappierNotificationDelegate *g_happier_notification_delegate = nil;

static BOOL happier_macos_bundle_supported(void) {
    NSString *bundleIdentifier = [NSBundle mainBundle].bundleIdentifier;
    return bundleIdentifier != nil && bundleIdentifier.length > 0;
}

int happier_macos_notifications_supported(void) {
    return happier_macos_bundle_supported() ? 1 : 0;
}

void happier_macos_notifications_init(HappierNotificationCallback callback) {
    g_happier_notification_callback = callback;
    if (!happier_macos_bundle_supported()) {
        return;
    }
    if (g_happier_notification_delegate == nil) {
        g_happier_notification_delegate = [[HappierNotificationDelegate alloc] init];
    }
    [UNUserNotificationCenter currentNotificationCenter].delegate = g_happier_notification_delegate;
}

int happier_macos_notifications_status(void) {
    if (!happier_macos_bundle_supported()) {
        return -1;
    }
    __block int result = -1;
    dispatch_semaphore_t semaphore = dispatch_semaphore_create(0);
    [[UNUserNotificationCenter currentNotificationCenter]
        getNotificationSettingsWithCompletionHandler:^(UNNotificationSettings *settings) {
            switch (settings.authorizationStatus) {
                case UNAuthorizationStatusAuthorized:
                case UNAuthorizationStatusProvisional:
                    result = 2;
                    break;
                case UNAuthorizationStatusDenied:
                    result = 1;
                    break;
                case UNAuthorizationStatusNotDetermined:
                default:
                    result = 0;
                    break;
            }
            dispatch_semaphore_signal(semaphore);
        }];
    dispatch_semaphore_wait(semaphore, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(2 * NSEC_PER_SEC)));
    return result;
}

int happier_macos_notifications_request_authorization(void) {
    if (!happier_macos_bundle_supported()) {
        return 1;
    }
    __block BOOL granted = NO;
    dispatch_semaphore_t semaphore = dispatch_semaphore_create(0);
    [[UNUserNotificationCenter currentNotificationCenter]
        requestAuthorizationWithOptions:(UNAuthorizationOptionAlert |
                                         UNAuthorizationOptionSound |
                                         UNAuthorizationOptionBadge)
                      completionHandler:^(BOOL didGrant, NSError *error) {
            (void)error;
            granted = didGrant;
            dispatch_semaphore_signal(semaphore);
        }];
    long timedOut = dispatch_semaphore_wait(
        semaphore,
        dispatch_time(DISPATCH_TIME_NOW, (int64_t)(120 * NSEC_PER_SEC))
    );
    return (timedOut == 0 && granted) ? 0 : 1;
}

int happier_macos_notifications_show(const char *identifier, const char *title, const char *body) {
    if (!happier_macos_bundle_supported() || identifier == NULL || title == NULL || body == NULL) {
        return 1;
    }
    NSString *requestIdentifier = [NSString stringWithUTF8String:identifier];
    NSString *notificationTitle = [NSString stringWithUTF8String:title];
    NSString *notificationBody = [NSString stringWithUTF8String:body];
    if (requestIdentifier.length == 0 || notificationTitle == nil || notificationBody == nil) {
        return 1;
    }
    UNMutableNotificationContent *content = [[UNMutableNotificationContent alloc] init];
    content.title = notificationTitle;
    content.body = notificationBody;
    content.sound = [UNNotificationSound defaultSound];
    UNNotificationRequest *request =
        [UNNotificationRequest requestWithIdentifier:requestIdentifier
                                             content:content
                                             trigger:nil];
    [[UNUserNotificationCenter currentNotificationCenter]
        addNotificationRequest:request
         withCompletionHandler:^(NSError *error) {
            if (error != nil && g_happier_notification_callback != NULL) {
                const char *utf8 = requestIdentifier.UTF8String;
                if (utf8 != NULL) {
                    g_happier_notification_callback(utf8, 2); // delivery failed
                }
            }
        }];
    return 0;
}
