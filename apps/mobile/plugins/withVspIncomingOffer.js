const { withAndroidManifest, withDangerousMod, AndroidConfig } = require('expo/config-plugins');
const fs = require('fs');
const path = require('path');

function withVspIncomingOffer(config) {
  config = withAndroidManifest(config, cfg => {
    const manifest = cfg.modResults;
    const app = AndroidConfig.Manifest.getMainApplicationOrThrow(manifest);
    app.service = app.service || [];
    app.service = app.service.filter(service => service.$['android:name'] !== 'expo.modules.notifications.service.ExpoFirebaseMessagingService');
    if (!app.service.some(service => service.$['android:name'] === 'expo.modules.vspincomingoffer.VspFirebaseMessagingService')) {
      app.service.push({
        $: { 'android:name': 'expo.modules.vspincomingoffer.VspFirebaseMessagingService', 'android:exported': 'false' },
        'intent-filter': [{ $: { 'android:priority': '1' }, action: [{ $: { 'android:name': 'com.google.firebase.MESSAGING_EVENT' } }] }]
      });
    }
    const permissions = manifest.manifest['uses-permission'] || [];
    if (!permissions.some(item => item.$['android:name'] === 'android.permission.USE_FULL_SCREEN_INTENT')) {
      permissions.push({ $: { 'android:name': 'android.permission.USE_FULL_SCREEN_INTENT' } });
    }
    manifest.manifest['uses-permission'] = permissions;
    return cfg;
  });

  return withDangerousMod(config, [
    'android',
    async cfg => {
      const from = path.join(cfg.modRequest.projectRoot, 'assets/sounds/incoming_service.wav');
      const toDir = path.join(cfg.modRequest.platformProjectRoot, 'app/src/main/res/raw');
      fs.mkdirSync(toDir, { recursive: true });
      fs.copyFileSync(from, path.join(toDir, 'incoming_service.wav'));
      return cfg;
    }
  ]);
}

module.exports = withVspIncomingOffer;
