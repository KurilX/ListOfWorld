// SteamVR 联动单测：参数识别、vrserver 退出状态机、manifest / vrappconfig 读写
// 使用独立临时目录与 mock，不依赖本机是否安装或运行 SteamVR。
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.join(__dirname, '..');
const svr = require(path.join(root, 'electron/steamvr.cjs'));

let pass = 0;
let fail = 0;
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log(`[OK] ${name}${extra ? ' — ' + extra : ''}`); }
  else { fail++; console.log(`[FAIL] ${name}${extra ? ' — ' + extra : ''}`); }
}

(async () => {
  console.log('=== 1. CLI 参数识别 ===');
  check('识别 --close-with-steamvr', svr.hasCloseWithSteamVrArg(['ListOfWorld.exe', '--close-with-steamvr']));
  check('大小写不敏感', svr.hasCloseWithSteamVrArg(['ListOfWorld.exe', '--CLOSE-WITH-STEAMVR']));
  check('未传参返回 false', !svr.hasCloseWithSteamVrArg(['ListOfWorld.exe', '--other']));

  console.log('\n=== 2. tasklist CSV 输出解析 ===');
  check('中文 Windows 无进程提示返回 false', !svr.parseVrServerTasklistOutput('信息: 没有运行的任务匹配指定标准。\r\n'));
  check('英文 Windows 无进程提示返回 false', !svr.parseVrServerTasklistOutput('INFO: No tasks are running which match the specified criteria.\r\n'));
  check('空输出返回 false', !svr.parseVrServerTasklistOutput(''));
  check('命中 vrserver.exe 返回 true', svr.parseVrServerTasklistOutput('"vrserver.exe","12345","Console","1","102,400 K"\r\n'));

  console.log('\n=== 3. 退出监听状态机（含瞬断容错） ===');
  let seq = [false, false, true, false, true, false, false];
  let idx = 0;
  let exitCount = 0;
  const watcher = svr.createSteamVrWatcher({
    isRunning: async () => seq[Math.min(idx++, seq.length - 1)],
    onExit: () => { exitCount += 1; },
    pollMs: 60000,
    missThreshold: 2
  });

  // 尚未看到 vrserver 运行，不触发退出
  await watcher.tick();
  await watcher.tick();
  check('SteamVR 未启动前不退出', exitCount === 0 && !watcher.getState().sawRunning);

  // 看到 vrserver 启动
  await watcher.tick();
  check('检测到 vrserver 运行后进入监听态', watcher.getState().sawRunning && exitCount === 0);

  // 连续 miss=1 后恢复，不误触发
  await watcher.tick();
  check('单次未检测到不触发退出', watcher.getState().missCount === 1 && exitCount === 0);
  await watcher.tick();
  check('进程恢复后 missCount 归零', watcher.getState().missCount === 0 && exitCount === 0);

  // 连续 2 次未检测到 -> 触发退出并停止
  await watcher.tick();
  await watcher.tick();
  check('连续两次未检测到后触发 onExit', exitCount === 1 && watcher.getState().stopped);
  watcher.stop();

  console.log('\n=== 4. Manifest 与 vrappconfig 读写（临时目录） ===');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'listofworld-steamvr-test-'));
  try {
    const localAppData = path.join(tmp, 'LocalAppData');
    const steamCfgDir = path.join(tmp, 'SteamConfig');
    const appDir = path.join(tmp, 'AppInstall', '新建文件夹 (2)', 'ListOfWorld');
    const exePath = path.join(appDir, 'ListOfWorld.exe');

    fs.mkdirSync(path.join(localAppData, 'openvr'), { recursive: true });
    fs.mkdirSync(steamCfgDir, { recursive: true });
    fs.mkdirSync(appDir, { recursive: true });
    fs.writeFileSync(exePath, '');

    fs.writeFileSync(
      path.join(localAppData, 'openvr', 'openvrpaths.vrpath'),
      JSON.stringify({ config: [steamCfgDir], version: 1 }, null, 2),
      'utf8'
    );
    // 预设一个已有旧版临时 key 与其他插件的 appconfig.json
    fs.writeFileSync(
      path.join(steamCfgDir, 'appconfig.json'),
      JSON.stringify({
        manifest_paths: [
          'E:\\steam2\\config\\steamapps.vrmanifest',
          path.join(appDir, 'ListOfWorld.vrmanifest')
        ]
      }, null, 3),
      'utf8'
    );
    fs.mkdirSync(path.join(steamCfgDir, 'vrappconfig'), { recursive: true });
    fs.writeFileSync(
      path.join(steamCfgDir, 'vrappconfig', 'com.custom.listofworld.vrappconfig'),
      JSON.stringify({ autolaunch: true }),
      'utf8'
    );

    const rEnable = svr.setSteamVrAutoLaunch(true, { exePath, localAppData });
    check('开启随 SteamVR 自启成功', rEnable.ok && rEnable.autoLaunch === true, rEnable.manifestPath);

    const manifest = JSON.parse(fs.readFileSync(rEnable.manifestPath, 'utf8'));
    check('manifest 带 --close-with-steamvr 参数', manifest.applications?.[0]?.arguments === '--close-with-steamvr');
    check('manifest app_key 正确', manifest.applications?.[0]?.app_key === svr.APP_KEY);

    const appCfg = JSON.parse(fs.readFileSync(path.join(steamCfgDir, 'appconfig.json'), 'utf8'));
    check('appconfig 去重并保留其它清单', appCfg.manifest_paths.length === 2);
    check('已迁移清理旧版临时 vrappconfig', !fs.existsSync(path.join(steamCfgDir, 'vrappconfig', 'com.custom.listofworld.vrappconfig')));

    const stOn = svr.getSteamVrStatus({ localAppData });
    check('getSteamVrStatus 返回已开启', stOn.installed && stOn.autoLaunch === true);

    const rDisable = svr.setSteamVrAutoLaunch(false, { exePath, localAppData });
    const stOff = svr.getSteamVrStatus({ localAppData });
    check('关闭随 SteamVR 自启成功', rDisable.ok && stOff.installed && stOff.autoLaunch === false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  console.log(`\n=== 结果: ${pass} 通过 / ${fail} 失败 ===`);
  process.exit(fail === 0 ? 0 : 1);
})();
