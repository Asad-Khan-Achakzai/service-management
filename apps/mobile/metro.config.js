const { getDefaultConfig } = require('expo/metro-config');
const path = require('path');

const projectRoot = __dirname;
const workspaceRoot = path.resolve(projectRoot, '../..');
const config = getDefaultConfig(projectRoot);

config.watchFolders = [workspaceRoot];
config.resolver.nodeModulesPaths = [
  path.resolve(projectRoot, 'node_modules'),
  path.resolve(workspaceRoot, 'node_modules')
];
const mobileReact = path.resolve(projectRoot, 'node_modules/react');
config.resolver.extraNodeModules = {
  react: require('fs').existsSync(mobileReact) ? mobileReact : path.resolve(workspaceRoot, 'node_modules/react')
};

module.exports = config;
