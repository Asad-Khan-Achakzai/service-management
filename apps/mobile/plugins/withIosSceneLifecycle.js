const { withAppDelegate, withInfoPlist } = require('expo/config-plugins');

// iOS 27 / Xcode 27 require the UIScene life cycle. SDK 54's template still
// creates the window in AppDelegate, which traps at launch with EXC_BREAKPOINT.
// Keep window creation in AppDelegate: SDK 54 expo-dev-client fatalErrors if no
// key window exists during didFinishLaunching. SceneDelegate only adopts it.
const MARKER = '// with-ios-scene-lifecycle';

const SCENE_DELEGATE = `
${MARKER}
class SceneDelegate: UIResponder, UIWindowSceneDelegate {
  var window: UIWindow?

  func scene(
    _ scene: UIScene,
    willConnectTo session: UISceneSession,
    options connectionOptions: UIScene.ConnectionOptions
  ) {
    guard let windowScene = scene as? UIWindowScene,
          let appDelegate = UIApplication.shared.delegate as? AppDelegate else {
      return
    }

    // Adopt the window AppDelegate already created and started React Native in.
    // Do not create a new window or move startReactNative here: on SDK 54,
    // ExpoDevLauncherAppDelegateSubscriber fatalErrors in didFinishLaunching
    // when no key window exists yet.
    let window = appDelegate.window ?? UIWindow(frame: windowScene.coordinateSpace.bounds)
    window.windowScene = windowScene
    self.window = window
    appDelegate.window = window
    window.makeKeyAndVisible()

    // Cold-start links arrive in connectionOptions. Under the scene life cycle,
    // application(_:open:options:) is not called unless we forward them.
    for context in connectionOptions.urlContexts {
      SceneDelegate.deliver(url: context.url, options: context.options)
    }
    for activity in connectionOptions.userActivities {
      SceneDelegate.deliver(userActivity: activity)
    }
    // A tap that launches a closed app arrives here under the scene life cycle.
    if let response = connectionOptions.notificationResponse {
      SceneDelegate.deliver(notification: response)
    }
  }

  func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
    for context in URLContexts {
      SceneDelegate.deliver(url: context.url, options: context.options)
    }
  }

  func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
    SceneDelegate.deliver(userActivity: userActivity)
  }

  // Forward through the app delegate so Expo subscribers (expo-linking,
  // expo-dev-launcher) still see the event on the path they expect.
  private static func deliver(url: URL, options sceneOptions: UIScene.OpenURLOptions) {
    guard let delegate = UIApplication.shared.delegate else { return }
    var options: [UIApplication.OpenURLOptionsKey: Any] = [
      .openInPlace: sceneOptions.openInPlace
    ]
    if let sourceApplication = sceneOptions.sourceApplication {
      options[.sourceApplication] = sourceApplication
    }
    if let annotation = sceneOptions.annotation {
      options[.annotation] = annotation
    }
    _ = delegate.application?(UIApplication.shared, open: url, options: options)
  }

  private static func deliver(userActivity: NSUserActivity) {
    guard let delegate = UIApplication.shared.delegate else { return }
    _ = delegate.application?(
      UIApplication.shared, continue: userActivity, restorationHandler: { _ in })
  }

  private static func deliver(notification response: UNNotificationResponse) {
    let center = UNUserNotificationCenter.current()
    center.delegate?.userNotificationCenter?(center, didReceive: response, withCompletionHandler: {})
  }
}
`;

const SCENE_MANIFEST = {
  UIApplicationSupportsMultipleScenes: false,
  UISceneConfigurations: {
    UIWindowSceneSessionRoleApplication: [
      {
        UISceneConfigurationName: 'Default Configuration',
        UISceneDelegateClassName: '$(PRODUCT_MODULE_NAME).SceneDelegate',
      },
    ],
  },
};

function withUserNotificationsImport(contents) {
  if (contents.includes('import UserNotifications')) return contents;
  if (contents.includes('import Expo\n')) return contents.replace('import Expo\n', 'import Expo\nimport UserNotifications\n');
  return `import UserNotifications\n${contents}`;
}

function transformAppDelegate(contents) {
  if (!/class AppDelegate\s*:\s*ExpoAppDelegate/.test(contents)) {
    throw new Error('withIosSceneLifecycle: AppDelegate.swift does not subclass ExpoAppDelegate');
  }
  const withImport = withUserNotificationsImport(contents);
  if (withImport.includes(MARKER)) {
    return `${withImport.slice(0, withImport.indexOf(MARKER)).trimEnd()}\n${SCENE_DELEGATE}`;
  }
  return `${withImport.trimEnd()}\n${SCENE_DELEGATE}`;
}

function withIosSceneLifecycle(config) {
  config = withAppDelegate(config, (cfg) => {
    cfg.modResults.contents = transformAppDelegate(cfg.modResults.contents);
    return cfg;
  });

  return withInfoPlist(config, (cfg) => {
    cfg.modResults.UIApplicationSceneManifest = SCENE_MANIFEST;
    // Tracking uses location. Do not add fetch, processing, or remote-notification.
    cfg.modResults.UIBackgroundModes = ['location'];
    return cfg;
  });
}

module.exports = withIosSceneLifecycle;
module.exports.transformAppDelegate = transformAppDelegate;
module.exports.SCENE_MANIFEST = SCENE_MANIFEST;
module.exports.MARKER = MARKER;
