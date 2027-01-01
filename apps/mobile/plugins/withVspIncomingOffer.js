const { withAndroidManifest, withDangerousMod, AndroidConfig } = require('expo/config-plugins');
const fs = require('fs');
const path = require('path');

const EXPO_MESSAGING_SERVICE = 'expo.modules.notifications.service.ExpoFirebaseMessagingService';
const VSP_MESSAGING_SERVICE = 'expo.modules.vspincomingoffer.VspFirebaseMessagingService';

function withVspIncomingOffer(config) {
  config = withAndroidManifest(config, cfg => {
    const manifest = cfg.modResults;
    if (!manifest.manifest.$['xmlns:tools']) {
      manifest.manifest.$['xmlns:tools'] = 'http://schemas.android.com/tools';
    }
    const app = AndroidConfig.Manifest.getMainApplicationOrThrow(manifest);
    app.service = app.service || [];
    // Library manifests merge after this file, so filtering the app manifest
    // does not remove Expo's service. tools:node="remove" does.
    app.service = app.service.filter(service => service.$['android:name'] !== EXPO_MESSAGING_SERVICE);
    app.service.push({
      $: { 'android:name': EXPO_MESSAGING_SERVICE, 'tools:node': 'remove' }
    });
    if (!app.service.some(service => service.$['android:name'] === VSP_MESSAGING_SERVICE)) {
      app.service.push({
        $: { 'android:name': VSP_MESSAGING_SERVICE, 'android:exported': 'false' },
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
