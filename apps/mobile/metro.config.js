const fs = require('fs');
const path = require('path');
const { getDefaultConfig } = require('expo/metro-config');

const projectRoot = __dirname;
const workspaceRoot = path.resolve(projectRoot, '../..');
const config = getDefaultConfig(projectRoot);

config.watchFolders = [workspaceRoot];
config.resolver.nodeModulesPaths = [
  path.resolve(projectRoot, 'node_modules'),
  path.resolve(workspaceRoot, 'node_modules')
];

const localPackages = {
  react: path.resolve(projectRoot, 'node_modules/react'),
  'react-dom': path.resolve(projectRoot, 'node_modules/react-dom'),
  scheduler: path.resolve(projectRoot, 'node_modules/scheduler')
};

config.resolver.extraNodeModules = Object.fromEntries(
  Object.entries(localPackages).map(([name, dir]) => [
    name,
    fs.existsSync(dir) ? fs.realpathSync(dir) : path.resolve(workspaceRoot, 'node_modules', name)
  ])
);

function resolveLocalPackage(moduleName) {
  for (const [name, dir] of Object.entries(localPackages)) {
    if (!fs.existsSync(dir)) continue;
    if (moduleName !== name && !moduleName.startsWith(`${name}/`)) continue;
    const subpath = moduleName === name ? '.' : `./${moduleName.slice(name.length + 1)}`;
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    const exported = pkg.exports?.[subpath];
    const relative = typeof exported === 'string'
      ? exported
      : exported?.default || exported?.['react-native'] || (subpath === '.' ? pkg.main || 'index.js' : subpath);
    const candidate = path.resolve(dir, relative);
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
    const withJs = `${candidate}.js`;
    if (fs.existsSync(withJs)) return withJs;
  }
  return null;
}

config.resolver.resolveRequest = (context, moduleName, platform) => {
  const local = resolveLocalPackage(moduleName);
  if (local) return { type: 'sourceFile', filePath: local };
  if (moduleName.startsWith('.')) {
    const candidate = path.resolve(path.dirname(context.originModulePath), moduleName);
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return { type: 'sourceFile', filePath: candidate };
    }
  }
  return context.resolveRequest(context, moduleName, platform);
};

module.exports = config;
