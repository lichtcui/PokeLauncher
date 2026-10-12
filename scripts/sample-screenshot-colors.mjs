#!/usr/bin/env node
/**
 * 真机截图 × 控件 bounds → 逐元素取色（视觉令牌对账用）。
 *
 * 为什么需要它：`shared/theme.json` 的令牌层只能保证「写出来的颜色是同一个值」，
 * 保证不了「真机上渲染出来的就是那个值」——两端各踩过一次，而且**都是靠真机像素对账才发现的**：
 * - 鸿蒙：`Text` 不写 `.fontColor` 走框架默认色（实测 `#313131`，不在令牌表里）；
 * - 安卓：`Text` 不写 `color` 取 `LocalContentColor`，没有外层 `Surface` 时是**纯黑**
 *   （实测首页大标题 `#000000`，当年代码注释还写着「= Material3 `onSurface` `#333333`，被令牌固定住了」）。
 *
 * 做法：截图（无损 PNG）+ 布局 dump 里的文本 bounds → 裁出那个文本的区域 → 统计颜色。
 * 判据看**非背景的最暗主色**（`≥ --min` 像素才算数）：字形抗锯齿会产生一整串混合色，
 * 纯色只出现在笔画最厚的地方，所以「众数」会被背景压掉、「最亮」会被纸底骗到，取「最暗的够量簇」最稳。
 *
 * 用法：
 * ```bash
 * # 安卓：uiautomator dump → XML
 * adb exec-out screencap -p > home.png
 * adb shell uiautomator dump /sdcard/ui.xml && adb pull /sdcard/ui.xml home.xml
 * node scripts/sample-screenshot-colors.mjs home.png --dump home.xml --all
 * node scripts/sample-screenshot-colors.mjs home.png --dump home.xml \
 *      --match 离线资源已就绪 --expect textPrimary --match 版本 --expect textSecondary
 *
 * # 鸿蒙：uitest dumpLayout → JSON（bounds 是同一套坐标，PNG 用 screenCap）
 * hdc shell uitest dumpLayout -p /data/local/tmp/ui.json -a
 * hdc file recv /data/local/tmp/ui.json ./ui.json
 * hdc shell uitest screenCap -p /data/local/tmp/s.png && hdc file recv /data/local/tmp/s.png ./s.png
 * node scripts/sample-screenshot-colors.mjs s.png --dump ui.json --all
 * ```
 *
 * `--expect` 收令牌名（从 `shared/theme.json` + `shared/ui.json` 查 hex，顺带把令牌名打进结论）、
 * `#RRGGBB` 或裸 `RRGGBB`（shell 会把 `#` 后的东西当注释吞掉，所以裸写法也认）；
 * 对不上时退出码 1（可以当发布前的一道闸）。`--match` 默认是**子串**匹配（一个片段会命中多个节点，
 逐个采样后一起报，别指望只出一行），要精确比对文案加 `--exact`；**带空格的文案记得加引号**
 （`--match 'PokeRogue 离线版'`，不加会被当第二个文件）。⚠️ 截图必须是 PNG：`snapshot_display` 的 JPEG
 * 会把品牌红 `#DA3838` 偏成 `#DA3738`，一测就假红（见 docs/android-port.md §4.4）。
 *
 * 边界：只管「文本的颜色」。图标/背景色没有 bounds 可依，要靠人读 dump（鸿蒙 `dumpLayout`
 * 的节点带 `backgroundColor`，安卓没有）。
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..');

function die(msg) {
  console.error(`✗ ${msg}`);
  process.exit(2);
}

// ------------------------------------------------------------------ 参数

function parseArgs(argv) {
  const opts = { matches: [], min: 20, top: 4, all: false, json: false, exact: false, dump: null, png: null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const next = () => argv[++i] ?? die(`${a} 缺参数`);
    if (a === '--dump') opts.dump = next();
    else if (a === '--match') opts.matches.push(next());
    else if (a === '--expect') {
      // --match X --expect Y [--match X2 --expect Y2]：期望值按出现顺序贴到 match 上
      const last = opts.matches[opts.matches.length - 1];
      if (last === undefined) die('--expect 必须跟在 --match 后面');
      opts.matches[opts.matches.length - 1] = { text: last, expect: next() };
    } else if (a === '--min') opts.min = Number(next());
    else if (a === '--top') opts.top = Number(next());
    else if (a === '--all') opts.all = true;
    else if (a === '--exact') opts.exact = true;
    else if (a === '--json') opts.json = true;
    else if (a.startsWith('-')) die(`未知参数 ${a}`);
    else if (opts.png === null) opts.png = a;
    else die(`多给了个文件 ${a}`);
  }
  if (opts.png === null) die('用法：sample-screenshot-colors.mjs <shot.png> --dump <ui.xml|ui.json> [--all|--match 文本]');
  if (opts.dump === null && opts.matches.length > 0) die('给了 --match 就必须给 --dump（否则没有 bounds 可依）');
  if (opts.min < 1) die('--min 至少 1');
  return opts;
}

// ------------------------------------------------------------------ PNG 解码

/**
 * 解 8bit、非隔行的 PNG（RGB / RGBA / 灰度 / 灰度+alpha）→ RGBA 缓冲。
 * 不引依赖：真机 `screencap` / `screenCap` 出的就是这几类，别的（调色板、隔行、16bit）宁可直接报错。
 */
function decodePng(buf) {
  if (buf.length < 8 || buf.readUInt32BE(0) !== 0x89504e47 || buf.readUInt32BE(4) !== 0x0d0a1a0a) {
    die('不是 PNG（JPEG 会偏色，像素判据必须用 PNG，见文件头注释）');
  }
  let pos = 8;
  let w = 0;
  let h = 0;
  let colorType = 0;
  const idat = [];
  while (pos + 8 <= buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      w = data.readUInt32BE(0);
      h = data.readUInt32BE(4);
      const depth = data[8];
      colorType = data[9];
      if (depth !== 8) die(`只支持 8bit PNG（实际 ${depth}bit）`);
      if (data[12] !== 0) die('不支持隔行（interlace）PNG');
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
    pos += 12 + len;
  }
  const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[colorType];
  if (channels === undefined) die(`不支持的 PNG 颜色类型 ${colorType}（只支持灰度 / RGB / 带 alpha 的两种）`);
  const raw = inflateSync(Buffer.concat(idat));
  const stride = w * channels;
  if (raw.length < (stride + 1) * h) die(`PNG 数据不完整（${raw.length} < ${(stride + 1) * h}）`);
  const px = Buffer.alloc(w * h * 4);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < h; y += 1) {
    const filter = raw[y * (stride + 1)];
    const cur = Buffer.from(raw.subarray(y * (stride + 1) + 1, y * (stride + 1) + 1 + stride));
    for (let i = 0; i < stride; i += 1) {
      const a = i >= channels ? cur[i - channels] : 0;
      const b = prev[i];
      const c = i >= channels ? prev[i - channels] : 0;
      let v = cur[i];
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      } else if (filter !== 0) die(`未知的 PNG 行滤波器 ${filter}`);
      cur[i] = v & 255;
    }
    for (let x = 0; x < w; x += 1) {
      const o = (y * w + x) * 4;
      const s = x * channels;
      if (channels >= 3) {
        px[o] = cur[s];
        px[o + 1] = cur[s + 1];
        px[o + 2] = cur[s + 2];
        px[o + 3] = channels === 4 ? cur[s + 3] : 255;
      } else {
        px[o] = px[o + 1] = px[o + 2] = cur[s];
        px[o + 3] = channels === 2 ? cur[s + 1] : 255;
      }
    }
    prev = cur;
  }
  return { w, h, px };
}

// ------------------------------------------------------------------ 布局 dump → 文本节点

/** `[x1,y1][x2,y2]` → 四元组；解析不了返回 null */
function parseBounds(str) {
  const m = /\[\s*(\d+)\s*,\s*(\d+)\s*\]\s*\[\s*(\d+)\s*,\s*(\d+)\s*\]/.exec(String(str ?? ''));
  return m ? [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])] : null;
}

/** 安卓 `uiautomator dump`：一行一个节点，取 `text` 与 `bounds` */
function nodesFromXml(text) {
  const out = [];
  for (const m of text.matchAll(/text="([^"]*)"[^>]*?bounds="(\[[^"]*?\])"/g)) {
    const b = parseBounds(m[2]);
    if (b && m[1].trim()) out.push({ text: m[1], bounds: b });
  }
  // 属性顺序可能反过来（bounds 在前）：再扫一遍补漏
  for (const m of text.matchAll(/bounds="(\[[^"]*?\])"[^>]*?text="([^"]*)"/g)) {
    const b = parseBounds(m[1]);
    if (b && m[2].trim() && !out.some((n) => n.text === m[2] && n.bounds.join() === b.join())) {
      out.push({ text: m[2], bounds: b });
    }
  }
  return out;
}

/** 鸿蒙 `uitest dumpLayout`：任意深度的 JSON 树，节点在 `attributes` 里 */
function nodesFromJson(root) {
  const out = [];
  const walk = (node) => {
    if (Array.isArray(node)) {
      for (const n of node) walk(n);
      return;
    }
    if (!node || typeof node !== 'object') return;
    if (!node || typeof node !== 'object') return;
    const attrs = node.attributes && typeof node.attributes === 'object' ? node.attributes : null;
    const src = attrs ?? node;
    const text = src.text ?? src.content ?? src.$text;
    const bounds = parseBounds(src.bounds ?? src.$bounds);
    if (typeof text === 'string' && text.trim() && bounds) out.push({ text, bounds });
    for (const [key, v] of Object.entries(node)) {
      // `attributes` 已经读过了：再递归进去会把同一个节点报第二遍
      if (key === 'attributes') continue;
      if (v && typeof v === 'object') walk(v);
    }
  };
  walk(root);
  return out;
}

function loadNodes(file) {
  const text = readFileSync(file, 'utf8');
  if (file.endsWith('.json') || text.trimStart().startsWith('{') || text.trimStart().startsWith('[')) {
    let json;
    try {
      json = JSON.parse(text);
    } catch (e) {
      die(`解析 ${file} 失败：${e.message}`);
    }
    return nodesFromJson(json);
  }
  return nodesFromXml(text);
}

// ------------------------------------------------------------------ 采样

const hex = (r, g, b) => `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
const lum = (r, g, b) => r + g + b;

/** 裁 bounds 区域统计颜色；返回背景色（众数）、够量的最暗色、top 列表 */
function sample(img, box, min) {
  const [x1, y1, x2, y2] = box;
  const counts = new Map();
  for (let y = Math.max(0, y1); y < Math.min(y2, img.h); y += 1) {
    for (let x = Math.max(0, x1); x < Math.min(x2, img.w); x += 1) {
      const o = (y * img.w + x) * 4;
      if (img.px[o + 3] < 128) continue; // 全透明=没画东西，不算
      const key = (img.px[o] << 16) | (img.px[o + 1] << 8) | img.px[o + 2];
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  if (sorted.length === 0) return null;
  const bg = sorted[0][0];
  const dark = sorted
    .filter(([key, n]) => n >= min && key !== bg)
    .sort((a, b) => lum(a[0] >> 16, (a[0] >> 8) & 255, a[0] & 255) - lum(b[0] >> 16, (b[0] >> 8) & 255, b[0] & 255))[0];
  return {
    background: `${hex(bg >> 16, (bg >> 8) & 255, bg & 255)} ×${sorted[0][1]}`,
    backgroundHex: hex(bg >> 16, (bg >> 8) & 255, bg & 255),
    backgroundCount: sorted[0][1],
    darkest: dark ? hex(dark[0] >> 16, (dark[0] >> 8) & 255, dark[0] & 255) : null,
    darkestCount: dark ? dark[1] : 0,
    top: sorted.slice(0, 8).map(([key, n]) => `${hex(key >> 16, (key >> 8) & 255, key & 255)}:${n}`),
  };
}

function loadTokens() {
  const table = new Map();
  for (const c of JSON.parse(readFileSync(join(REPO, 'shared', 'theme.json'), 'utf8')).colors) {
    table.set(c.name, c.value.toUpperCase());
  }
  // `shared/ui.json` 里也有颜色（目前只有 `GAME_BG_COLOR`，`kind` 是 `argb`）：游戏页那种
  // 「整块底色」的断言只能写它，不收就得到 `--expect #GAME_BG_COLOR` 这种自欺欺人的结论。
  for (const item of JSON.parse(readFileSync(join(REPO, 'shared', 'ui.json'), 'utf8')).items) {
    if ((item.kind === 'color' || item.kind === 'argb') && /^#[0-9A-Fa-f]{6}$/.test(item.value)) {
      table.set(item.name, item.value.toUpperCase());
    }
  }
  return table;
}

// ------------------------------------------------------------------ 主流程

const opts = parseArgs(process.argv.slice(2));
const tokens = loadTokens();
const img = decodePng(readFileSync(opts.png));
const nodes = opts.dump === null ? [] : loadNodes(opts.dump);

const wanted = opts.all
  ? nodes.map((n) => ({ text: n.text, expect: null }))
  : opts.matches.map((m) => (typeof m === 'string' ? { text: m, expect: null } : m));

if (wanted.length === 0) die('没有要采样的元素（给 --all 或 --match 文本片段）');

const results = [];
let failed = 0;
for (const want of wanted) {
  const hit = opts.all
    ? nodes.filter((n) => n.text === want.text && n.bounds[2] > n.bounds[0])
    : nodes.filter((n) => (opts.exact ? n.text === want.text : n.text.includes(want.text)));
  if (hit.length === 0) {
    results.push({ text: want.text, error: '布局 dump 里找不到这段文本' });
    if (want.expect) failed += 1;
    continue;
  }
  for (const node of hit) {
    // 零面积 = uiautomator 对滚出视口的子节点给的占位 bounds，不是「对不上」，直接跳过。
    // 极窄/极矮（< 8px）同理：实测设置页滚到底时行尾那个「›」被 dump 成 `[1015,2384][1036,2387]`
    // （21×3），那个高度连字形都装不下，采出来必然是一堆混合色（假红）。
    if (
      node.bounds[2] <= node.bounds[0] ||
      node.bounds[3] <= node.bounds[1] ||
      node.bounds[2] - node.bounds[0] < 8 ||
      node.bounds[3] - node.bounds[1] < 8
    ) {
      if (!opts.all)
        results.push({
          text: node.text,
          bounds: node.bounds,
          skipped: `节点被截断/不可见（${node.bounds[2] - node.bounds[0]}×${node.bounds[3] - node.bounds[1]}），跳过`,
        });
      continue;
    }
    const s = sample(img, node.bounds, opts.min);
    if (s === null) {
      results.push({ text: node.text, bounds: node.bounds, error: '区域里没有不透明像素' });
      if (want.expect) failed += 1;
      continue;
    }
    const row = { text: node.text, bounds: node.bounds, ...s };
    if (want.expect) {
      const token = tokens.has(want.expect.replace(/^THEME\./, '')) ? want.expect.replace(/^THEME\./, '') : null;
      // 裸 hex 也认（`--expect 484050` 与 `--expect '#484050'` 等价）：shell 会把 `#` 后的东西
      // 当注释吞掉，所以不带上 `#` 的写法反而是常用写法。
      const rawExpect = want.expect.toUpperCase();
      const wantHex = token ? tokens.get(token) : (rawExpect.startsWith('#') ? rawExpect : `#${rawExpect}`);
      // 半透明色（alpha≠FF，如 scrimLight `#33000000`）会被叠到下层内容上，采样出来一定不是令牌值：
      // 像素判据对它**不适用**（不是「对不上」，也不是「不需要验」——它只能靠读代码）。
      if (wantHex.length === 9 && !wantHex.startsWith('#FF')) {
        row.expect = token ? `${token} ${wantHex}` : wantHex;
        row.skipped = '半透明色，像素对账不适用（换不透明的令牌，或改读源码）';
        results.push(row);
        continue;
      }
      row.expect = token ? `${token} ${wantHex}` : wantHex;
      // 命中判据有两路：① 文字色（非背景的最暗够量簇）；② 整个区域就是该纯色（如安全区/底色带，
      // 这种区域「背景色 = 期望色」且像素数远大于阈值，两个分支都算过）。
      if (s.darkest !== null && s.darkest.toUpperCase() === wantHex) {
        row.pass = true;
        row.hitAs = '文字色';
      } else if (s.backgroundHex.toUpperCase() === wantHex && s.backgroundCount >= opts.min) {
        row.pass = true;
        row.hitAs = '整区纯色';
      } else {
        row.pass = false;
      }
      if (!row.pass) failed += 1;
    }
    results.push(row);
  }
}

if (opts.json) {
  console.log(JSON.stringify({ png: opts.png, dump: opts.dump, min: opts.min, results }, null, 2));
} else {
  console.log(`${opts.png}（${img.w}×${img.h}，最暗簇阈值 ≥${opts.min}px）`);
  for (const r of results) {
    const where = r.bounds ? `[${r.bounds.join(',')}]` : '';
    if (r.error) {
      console.log(`  ⚠ ${JSON.stringify(r.text.slice(0, 34))} ${where} — ${r.error}`);
      continue;
    }
    if (r.skipped) {
      console.log(`  · ${JSON.stringify(r.text.slice(0, 34))} ${where} — ${r.skipped}`);
      continue;
    }
    const mark = r.pass === undefined ? '·' : r.pass ? '✓' : '✗';
    const exp = r.expect === undefined ? '' : `  期望 ${r.expect} ${r.pass ? `（命中${r.hitAs}）` : '（对不上！）'}`;
    console.log(
      `  ${mark} ${JSON.stringify(r.text.slice(0, 34))} ${where}\n` +
        `      背景 ${r.background} → 最暗 ${r.darkest ?? '（无）'} ×${r.darkestCount}${exp}\n` +
        `      top ${r.top.join(' ')}`
    );
  }
  console.log(failed === 0 ? '✓ 全部命中' : `✗ ${failed} 处对不上`);
}
process.exit(failed === 0 ? 0 : 1);
