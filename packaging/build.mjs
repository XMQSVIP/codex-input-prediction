import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync, symlinkSync, copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import manifest from '../package.json' with { type: 'json' };

const run = (cmd, ...args) => execFileSync(cmd, args, { stdio: 'inherit' });
const bundle = 'build/prediction.mjs';
const license = 'node_modules/smol-toml/LICENSE';
const target = process.argv[2] ?? 'all';
if (!['all','mac','windows'].includes(target)) throw Error('Expected mac, windows or all');
mkdirSync('dist', { recursive: true });
await build({
  entryPoints: ['scripts/composer-prediction/launch.mjs'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  outfile: bundle,
  banner: { js: '/*! smol-toml\n' + readFileSync(license, 'utf8') + '\n*/' },
});
run(process.execPath, '--check', bundle);

if (target !== 'windows') {
  const stage = mkdtempSync('build/dmg-');
  const app = stage + '/Codex 输入预测.app';
  const contents = app + '/Contents';
  const resources = contents + '/Resources';
  mkdirSync(contents + '/MacOS', { recursive: true });
  mkdirSync(resources);
  copyFileSync(bundle, resources + '/prediction.mjs');
  copyFileSync(license, resources + '/smol-toml-LICENSE.txt');
  run('swift', 'packaging/icon.swift');
  run('iconutil', '-c', 'icns', 'build/Prediction.iconset', '-o', resources + '/Prediction.icns');
  run('clang', '-Wall', '-Werror', '-fobjc-arc', '-arch', 'arm64', '-arch', 'x86_64',
    '-mmacosx-version-min=12.0', '-framework', 'Cocoa', 'packaging/mac.m', '-o', contents + '/MacOS/Prediction');
  writeFileSync(contents + '/Info.plist', `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>Prediction</string>
<key>CFBundleName</key><string>Codex 输入预测</string>
<key>CFBundleIdentifier</key><string>com.xmqsvip.codex-input-prediction</string>
<key>CFBundleIconFile</key><string>Prediction.icns</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>${manifest.version}</string>
<key>CFBundleVersion</key><string>${manifest.version}</string>
<key>LSMinimumSystemVersion</key><string>12.0</string>
<key>LSUIElement</key><true/>
</dict></plist>`);
  run('plutil', '-lint', contents + '/Info.plist');
  run('codesign', '--force', '--sign', process.env.MAC_SIGN_IDENTITY || '-', '--options', 'runtime', app);
  run('codesign', '--verify', '--strict', app);
  symlinkSync('/Applications', stage + '/Applications');
  const dmg = 'dist/Codex输入预测-macOS.dmg';
  run('hdiutil', 'create', '-ov', '-volname', 'Codex 输入预测', '-srcfolder', stage, '-format', 'UDZO', dmg);
  run('hdiutil', 'verify', dmg);
  run('ditto', '-c', '-k', '--keepParent', app, 'dist/Codex输入预测-macOS.zip');
  rmSync(stage, { recursive: true });
}

if (target !== 'mac') {
  const { attach, installPrediction } = await import('../scripts/composer-prediction/renderer.mjs');
  const { fallback } = await import('../scripts/composer-prediction/settings.mjs');
  const expression = '(' + attach.toString() + ')(' + installPrediction.toString() + ',' + JSON.stringify(fallback) + ')';
  const version = '0.19.0';
  const archive = 'build/quickjs-' + version + '.zip';
  const digest = 'c7eebcc5f2e0280c228c4f57358e4d096b406baaf35fc083d466ed69f3c110e7';
  if (!existsSync(archive))
    run('curl', '-fsSL', '--retry', '2', '-o', archive, 'https://codeload.github.com/quickjs-ng/quickjs/zip/refs/tags/v' + version);
  if (createHash('sha256').update(readFileSync(archive)).digest('hex') !== digest)
    throw Error('QuickJS archive failed verification: ' + archive);
  const qjs = 'build/quickjs-' + version;
  run(process.platform === 'linux' ? 'bsdtar' : 'tar', '-xf', archive, '-C', 'build');
  await build({
    entryPoints: ['packaging/windows-bridge.mjs'],
    bundle: true,
    platform: 'neutral',
    format: 'iife',
    target: 'es2022',
    define: { RENDERER_SOURCE: JSON.stringify(expression) },
    minify: true,
    outfile: 'build/controller.js',
    banner: { js: '/*! QuickJS-NG\n' + readFileSync(qjs + '/LICENSE', 'utf8') +
      '\nsmol-toml\n' + readFileSync(license, 'utf8') + '\n*/' },
  });
  const bytes = readFileSync('build/controller.js');
  const lines = [];
  for (let i = 0; i < bytes.length; i += 64)
    lines.push(bytes.subarray(i, i + 64).join(',') + ',');
  writeFileSync('build/controller.h', 'static const char controller[] = {\n' + lines.join('\n') + '\n0};\n');
  const zig = process.env.ZIG || 'zig';
  const out = 'build/windows.exe';
  run(zig, 'cc', '-target', 'x86_64-windows-gnu', '-Os', '-DNDEBUG', '-D_GNU_SOURCE',
    '-DWIN32_LEAN_AND_MEAN', '-Wl,--subsystem,windows', '-municode', '-Ibuild', '-I' + qjs,
    'packaging/windows.c', ...['quickjs', 'dtoa', 'libregexp', 'libunicode'].map(f => qjs + '/' + f + '.c'),
    '-lcomdlg32', '-lshell32', '-luser32', '-lwinhttp', '-lbcrypt', '-o', out);
  const { Data, Resource, NtExecutable, NtExecutableResource } = await import('resedit');
  const icon = Data.IconFile.from(readFileSync('packaging/Prediction.ico'));
  const exe = NtExecutable.from(readFileSync(out));
  const resources = NtExecutableResource.from(exe);
  Resource.IconGroupEntry.replaceIconsForResource(
    resources.entries, 1, 0, icon.icons.map(item => item.data),
  );
  const info = Resource.VersionInfo.create(2052, { fileOS: 0x40004, fileType: 1 }, []);
  const [major, minor, patch] = manifest.version.split('.').map(Number);
  info.setFileVersion(major, minor, patch, 0, 2052);
  info.setProductVersion(major, minor, patch, 0, 2052);
  info.setStringValues({ lang: 2052, codepage: 1200 }, {
    FileDescription: 'Codex 输入预测',
    ProductName: 'Codex 输入预测',
    InternalName: 'Codex输入预测',
    OriginalFilename: 'Codex输入预测.exe',
  });
  info.outputToResourceEntries(resources.entries);
  resources.outputResource(exe);
  writeFileSync('dist/Codex输入预测.exe', Buffer.from(exe.generate()));
}
