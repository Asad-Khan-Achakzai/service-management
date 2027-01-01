
const app = require('./app.json');

const mapsKey =
  process.env.EXPO_PUBLIC_GOOGLE_MAPS_ANDROID_KEY || 'missing-maps-key';

module.exports = {
  expo: {
    ...app.expo,
    extra: {
      ...app.expo?.extra,
      eas: {
        ...app.expo?.extra?.eas,
        projectId: '1a7f6c5c-e126-4bc2-b3f6-6682fd3f6f08',
      },
    },

    ios: {
      ...app.expo.ios,
      deploymentTarget: '15.0',
      bundleIdentifier: process.env.APP_VARIANT === 'production' ? 'com.vsp.mobile' : 'com.asadkhan.vsp.dev',
    },

    android: {
      ...app.expo.android,
      googleServicesFile: "./google-services.json",
      config: {
        ...app.expo.android?.config,
        googleMaps: {
          apiKey: mapsKey,
        },
      },
    },

    plugins: (app.expo.plugins || []).map(plugin => {
      if (!Array.isArray(plugin) || plugin[0] !== 'expo-notifications') return plugin;
      return [
        'expo-notifications',
        {
          ...plugin[1],
          mode: process.env.APP_VARIANT === 'production' ? 'production' : 'development',
        },
      ];
    }),
  },
};
