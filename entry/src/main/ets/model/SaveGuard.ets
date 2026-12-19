import { common } from '@kit.AbilityKit';
import { fileIo as fs } from '@kit.CoreFileKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { SAVE_GUARD_JS } from '../common/SharedJs';

const DOMAIN: number = 0x0000;
const TAG: string = 'SaveGuard';

/**
 * 存档快照：把游戏 Web 的 localStorage 镜像一份到 filesDir。
 *
 * 背景：游戏存档存在 Web 的 localStorage，物理位置是 `<沙箱>/cache/web/`。
 * 一旦「清除缓存」（系统设置或 `bm clean -c`）把它清掉，存档就没了，
 * 而这不是用户主动删除数据的预期后果。
 *
 * filesDir 不受清除缓存影响，所以在这里留一份快照；进入游戏页时若发现
 * localStorage 为空，就从快照回填。快照只做兜底，不覆盖任何数据。
 *
 * 覆盖不到的场景（见 README「存档导入 / 导出」）：卸载重装、`bm clean -d` 清数据。
 * 那两种情况下整个沙箱都会被删，只能用游戏内「导出存档」落到公共目录兜底。
 */
const SNAPSHOT_DIR: string = 'saves';
const SNAPSHOT_FILE: string = 'localstorage.json';
const SNAPSHOT_BAK: string = 'localstorage.bak.json';

/** 模块级上下文，与 CheatState / LocalHttpServer 一致，由 EntryAbility 注入 */
let filesDir: string = '';

export function initSaveGuard(ctx: common.UIAbilityContext): void {
  filesDir = ctx.filesDir;
  // 预载已落盘内容：否则启动后第一次 flush 即使内容没变也会重写一遍
  diskContent = readSnapshot();
  hilog.info(DOMAIN, TAG, 'init, snapshot dir = %{public}s cached=%{public}d',
    dirOf(), diskContent.length);
}

function dirOf(): string {
  return filesDir + '/' + SNAPSHOT_DIR;
}

function pathOf(): string {
  return dirOf() + '/' + SNAPSHOT_FILE;
}

function bakPathOf(): string {
  return dirOf() + '/' + SNAPSHOT_BAK;
}

function readText(path: string): string {
  try {
    if (!fs.accessSync(path)) {
      return '';
    }
    return fs.readTextSync(path);
  } catch (err) {
    hilog.warn(DOMAIN, TAG, 'readText %{public}s failed: %{public}s', path, JSON.stringify(err));
    return '';
  }
}

/** 异步写入：避免主线程同步写 ~500KB 快照造成卡顿 */
function writeTextAsync(path: string, data: string): Promise<void> {
  return fs.open(path, fs.OpenMode.CREATE | fs.OpenMode.READ_WRITE | fs.OpenMode.TRUNC)
    .then((fd: fs.File) => {
      return fs.write(fd.fd, data).then(() => {
        fs.closeSync(fd);
      }).catch((err: Error) => {
        try {
          fs.closeSync(fd);
        } catch (e) {
          // ignore
        }
        throw err;
      });
    });
}

/** 已成功落盘的内容（用于去重） */
let diskContent: string = '';
/** 待写内容（写入期间再次提交时只保留最新一份，自动合并中间快照） */
let queuedContent: string = '';
/** 串行写盘循环是否在运行 */
let writing: boolean = false;

/** 把主文件改名为 .bak（原子、不复制数据）：写主文件途中被杀也能从 .bak 恢复 */
function rotateBackup(main: string, bak: string): void {
  try {
    if (!fs.accessSync(main)) {
      return;
    }
    if (fs.accessSync(bak)) {
      fs.unlinkSync(bak);
    }
    fs.renameSync(main, bak);
  } catch (err) {
    hilog.warn(DOMAIN, TAG, 'rotate snapshot failed: %{public}s', JSON.stringify(err));
  }
}

async function doWrite(data: string): Promise<void> {
  try {
    const dir: string = dirOf();
    if (!fs.accessSync(dir)) {
      fs.mkdirSync(dir, true);
    }
    const main: string = pathOf();
    // 先把上一份滚到 .bak，再写主文件
    rotateBackup(main, bakPathOf());
    await writeTextAsync(main, data);
    diskContent = data;
    hilog.info(DOMAIN, TAG, 'snapshot saved: %{public}d bytes', data.length);
  } catch (err) {
    hilog.error(DOMAIN, TAG, 'writeSnapshot failed: %{public}s', JSON.stringify(err));
    // 写失败不更新 diskContent / 不清空 queuedContent：后续 flush 可自然重试
  }
}

/** 单写者循环：只写 queuedContent 的最新快照，写入期间被新快照覆盖的中间版本直接跳过 */
async function drainWrites(): Promise<void> {
  try {
    while (queuedContent.length > 0) {
      const payload: string = queuedContent;
      queuedContent = '';
      if (payload === diskContent) {
        continue;
      }
      await doWrite(payload);
    }
  } finally {
    writing = false;
  }
}

/**
 * 提交快照（异步、去重、串行、合并中间版本）。
 * 内容与已落盘/在写内容相同则直接跳过——游戏内每 60s 会无条件触发一次 flush，
 * 没有变化时不应产生任何 IO。
 */
function writeSnapshot(data: string): void {
  if (filesDir.length === 0 || data.length <= 2) {
    return;
  }
  if (data === queuedContent) {
    return;
  }
  if (!writing && data === diskContent) {
    return;
  }
  queuedContent = data;
  if (writing) {
    return;
  }
  writing = true;
  drainWrites().catch((err: Error) => {
    writing = false;
    hilog.error(DOMAIN, TAG, 'drain snapshot failed: %{public}s', JSON.stringify(err));
  });
}

/** 读取快照；主文件不可用时退回 .bak */
function readSnapshot(): string {
  const main: string = readText(pathOf());
  if (main.length > 2) {
    return main;
  }
  return readText(bakPathOf());
}

/**
 * 注入到游戏页的存档守卫脚本。
 *
 * 执行时机在 `<head>` 内、游戏脚本之前，因此能保证「先回填再被游戏读取」。
 * 与原生侧通过 `javaScriptProxy` 暴露的 `PokeSaveGuard` 通信。
 */
export function buildSaveGuardScript(): string {
  /**
   * 注入的 JS 来自 `shared/js/save-guard.js`（两端逐字共享，见 shared/README.md）。
   * 设计要点（改共享文件前先确认仍然成立）：
   * - 桥可能比 head 脚本晚一步就绪：轮询等待，数据安全功能不能有静默失败；
   * - `flush(true)` 用于 pagehide / beforeunload / 切后台 等兜底时机（可能漏掉 hook 安装前的写入），
   *   常规 flush 仅在脏时执行；
   * - 只在 localStorage 被整体清空时才回填，避免把用户主动删掉的存档又复活。
   */
  const js: string = SAVE_GUARD_JS;

  return '<script>(function(){try{' + js +
    '}catch(e){console.log("SAVEGUARD err "+e);}})();<\/script>';
}

/**
 * 暴露给注入脚本的原生对象（`javaScriptProxy` 的 object）。
 * 方法名与 `buildSaveGuardScript()` 中的调用一一对应。
 */
export class SaveGuardBridge {
  private restoredCount: number = 0;

  /** JS 侧读取快照（localStorage 为空时用于回填） */
  load(): string {
    const data: string = readSnapshot();
    hilog.info(DOMAIN, TAG, 'load snapshot: %{public}d bytes', data.length);
    return data;
  }

  /** JS 侧提交快照（异步、去重，无变化时零 IO） */
  save(data: string): void {
    writeSnapshot(data);
  }

  /** JS 侧回填成功后回报，供页面提示用户 */
  notifyRestored(count: number): void {
    this.restoredCount = count;
    hilog.info(DOMAIN, TAG, 'restored %{public}d keys from snapshot', count);
  }

  /** 本次进入游戏页是否发生过回填（0 表示没有） */
  getRestoredCount(): number {
    return this.restoredCount;
  }
}
