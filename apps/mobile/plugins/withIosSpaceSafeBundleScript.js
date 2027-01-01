const { withXcodeProject } = require('expo/config-plugins');

const UNQUOTED_BUNDLE_INVOCATION =
  '`"$NODE_BINARY" --print "require(\'path\').dirname(require.resolve(\'react-native/package.json\')) + \'/scripts/react-native-xcode.sh\'"`';
const QUOTED_BUNDLE_INVOCATION = `"${UNQUOTED_BUNDLE_INVOCATION}"`;

function quoteBundleScript(script) {
  if (typeof script !== 'string') {
    return script;
  }

  if (script.includes(QUOTED_BUNDLE_INVOCATION)) {
    return script;
  }

  if (script.includes(UNQUOTED_BUNDLE_INVOCATION)) {
    return script.replace(UNQUOTED_BUNDLE_INVOCATION, QUOTED_BUNDLE_INVOCATION);
  }

  // CocoaPods / xcode parsers sometimes keep pbxproj escaping in the in-memory script.
  const escapedUnquoted = UNQUOTED_BUNDLE_INVOCATION.replace(/"/g, '\\"');
  const escapedQuoted = QUOTED_BUNDLE_INVOCATION.replace(/"/g, '\\"');
  if (script.includes(escapedQuoted)) {
    return script;
  }
  if (script.includes(escapedUnquoted)) {
    return script.replace(escapedUnquoted, escapedQuoted);
  }

  return script;
}

function withIosSpaceSafeBundleScript(config) {
  return withXcodeProject(config, (config) => {
    const phases = config.modResults.hash.project.objects.PBXShellScriptBuildPhase || {};

    for (const key of Object.keys(phases)) {
      const phase = phases[key];
      if (!phase || typeof phase !== 'object' || typeof phase.shellScript !== 'string') {
        continue;
      }

      const name = String(phase.name || '').replace(/"/g, '');
      if (name !== 'Bundle React Native code and images') {
        continue;
      }

      phase.shellScript = quoteBundleScript(phase.shellScript);
    }

    return config;
  });
}

module.exports = withIosSpaceSafeBundleScript;
