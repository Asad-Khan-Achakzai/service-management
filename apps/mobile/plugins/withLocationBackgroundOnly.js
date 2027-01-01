const { withInfoPlist } = require('expo/config-plugins');

/** Keep iOS background execution limited to location tracking. */
function withLocationBackgroundOnly(config) {
  return withInfoPlist(config, cfg => {
    cfg.modResults.UIBackgroundModes = ['location'];
    return cfg;
  });
}

module.exports = withLocationBackgroundOnly;
