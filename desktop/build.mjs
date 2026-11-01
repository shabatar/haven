// Builds Haven.app into dist/ (macOS, current architecture).
import { packager } from '@electron/packager';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [appPath] = await packager({
  dir: root,
  out: path.join(root, 'dist'),
  name: 'Haven',
  platform: 'darwin',
  arch: process.arch,
  icon: path.join(root, 'desktop/assets/icon.icns'),
  appBundleId: 'local.haven.app',
  appCategoryType: 'public.app-category.productivity',
  appCopyright: 'Private, local-first workspace',
  overwrite: true,
  asar: true,
  prune: true,
  ignore: [/^\/dist($|\/)/, /^\/vault($|\/)/, /^\/desktop\/build\.mjs$/, /^\/README\.md$/, /^\/test($|\/)/, /^\/eslint\.config\.js$/, /^\/\.git/, /\.DS_Store$/],
  extendInfo: { NSHighResolutionCapable: true, LSApplicationCategoryType: 'public.app-category.productivity' },
});
console.log(`Built ${path.join(appPath, 'Haven.app')}`);
