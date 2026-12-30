"""UI 约定门禁（CheckUiConventions）

背景（V3.7.26）：
    项目不引入视觉组件库，UI 一致性靠「约定 + 脚本」维持。本脚本把两条**硬约定**
    与四项**棘轮指标**固化下来，防止改造后再次腐化。

硬错误（退出码 1）：
    1. `window.confirm` / `window.alert` —— 必须走 ui/confirm.ts 的 confirm()。
       唯一豁免：调用行（或前 3 行）含 `ui-confirm-exempt` 注释并说明原因
       （现有豁免点：高德验证窗口，异步确认会丢失用户手势导致 window.open 被拦截）。
    2. `transition: all` —— 会把 width/height 一并纳入过渡，触发重排；
       必须显式列出属性。

棘轮指标（只降不增）：
    z-index 数字魔数 / 原生 <select> / 内联 <svg> / 硬编码十六进制色值
    基线存 Scripts/ui-conventions-baseline.json；当前值超过基线即失败。
    降低后请手动更新基线（或运行 --update）。

色值扫描口径说明（2026-12-25 拍板）：
    HEX_RE 仅扫描 6 位十六进制色值（#[0-9a-fA-F]{6}\\b），刻意排除 3 位短写（#fff/#000 等）
    以避免误伤 URL fragment 锚点与短 ID 文本，同时完整覆盖业务色板与主题令牌。

用法：
    python Scripts/CheckUiConventions.py              # 校验
    python Scripts/CheckUiConventions.py --update      # 用当前值重写基线（仅在有下降时使用）
退出码：0 通过；1 存在硬错误或指标回退。
"""
import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, 'frontend', 'src')
BASELINE = os.path.join(ROOT, 'Scripts', 'ui-conventions-baseline.json')

# 主题/令牌源文件：十六进制是它们的存在意义，不计入硬编码色值
HEX_EXEMPT_FILES = {
    'assets/theme.css',
    'assets/toc-theme.css',
    'assets/ui-panel-theme.css',
    'domains/common/portrayal/presets.ts',
    # KML 颜色交换：AABBGGRR/CSS 颜色解析的常量映射是数据，不是 UI 样式令牌。
    'domains/common/portrayal/kmlStyleExchange.ts',
    'domains/common/portrayal/symbolIcon.ts',
    # 制图分类色带与「其它/无值」默认色是地图表达数据，不是 UI 样式令牌。
    'domains/common/portrayal/classification.ts',
}

# 地图表达纹理是提供给Cesium的图像资源，并非Vue模板的UI图标。
# 只豁免此编译器的SVG数据URL助手；所有组件和其它TS中的SVG仍纳入棘轮。
SVG_ASSET_FILES = {'domains/cesium/services/portrayal/cesiumEntitySnapshot.ts'}

CONFIRM_RE = re.compile(r'\bwindow\.(?:confirm|alert)\s*\(')
TRANSITION_ALL_RE = re.compile(r'transition\s*:\s*all\b')
Z_INDEX_RE = re.compile(r'z-index\s*:\s*\d+')
SELECT_RE = re.compile(r'<select\b')
INLINE_SVG_RE = re.compile(r'<svg\b')
HEX_RE = re.compile(r'#[0-9a-fA-F]{6}\b')

EXEMPT_MARK = 'ui-confirm-exempt'
EXEMPT_LOOKBACK = 3


def iter_files():
    """遍历前端源码（跳过 node_modules / dist 与二进制资源）。"""
    for dirpath, dirnames, filenames in os.walk(SRC):
        dirnames[:] = [d for d in dirnames if d not in ('node_modules', 'dist')]
        for name in filenames:
            if not name.endswith(('.vue', '.ts', '.css')):
                continue
            yield os.path.join(dirpath, name)


def rel(path):
    return os.path.relpath(path, SRC).replace(os.sep, '/')


def strip_block_comments(line, state):
    """剥离一行里的注释，返回可参与判定的代码文本；块注释状态就地更新在 state 里。

    state = {'css': bool, 'html': bool}，分别表示当前是否处于 `/* ... */` 与 `<!-- ... -->` 内。

    V3.7.25 T12 修复：原实现只跳过以 `*` / `/*` / `//` 开头的整行，于是
      · CSS/JS 块注释里以 `·` 等字符开头的续行（user-center-theme.css 的设计约束说明）
      · .vue 模板 `<!-- ... -->` 里引用约定写法的文案
    都会被当成代码，命中 `transition: all` / `<select` 等正则产生误报
    （后者甚至会让「把原生 <select> 换成 ThemedSelect」的说明注释本身被计成一次违规）。

    三条规则：
      1. 块注释内（CSS/JS 的 `/* */`、模板的 `<!-- -->`）一律不参与判定；
      2. `/* ... */` 与代码同行时只判定注释之外的代码部分；
      3. 块注释之外遇到 `//` 即视为行注释：本行其余内容不判定，且**不改变块注释状态**——
         否则 `// ... /proxy/*（说明）` 这类行注释里的 `/*` 会把后续整段代码吞进
         「注释中」状态，造成大范围漏判（比误报危险得多）。

    已知取舍：字符串字面量里的 `/*`、`<!--`、`//`（如 URL）会被当作注释起点，
    代价是漏判而非误报——门禁宁可少报，不可因注释文案卡住整批提交。
    """
    out = []
    index = 0
    length = len(line)
    while index < length:
        if state['css']:
            end = line.find('*/', index)
            if end == -1:
                return ''.join(out)
            index = end + 2
            state['css'] = False
            continue
        if state['html']:
            end = line.find('-->', index)
            if end == -1:
                return ''.join(out)
            index = end + 3
            state['html'] = False
            continue

        candidates = []
        pos = line.find('/*', index)
        if pos != -1:
            candidates.append((pos, 'css'))
        pos = line.find('<!--', index)
        if pos != -1:
            candidates.append((pos, 'html'))
        pos = line.find('//', index)
        if pos != -1:
            candidates.append((pos, 'line'))
        if not candidates:
            out.append(line[index:])
            break

        start, kind = min(candidates)
        out.append(line[index:start])
        if kind == 'line':
            break  # 行注释：其余内容不判定，也不进入任何块注释状态
        index = start + (2 if kind == 'css' else 4)
        state[kind] = True
    return ''.join(out)


def scan():
    """扫描源码，返回 (硬错误列表, 指标计数字典, 指标明细)。"""
    hard_errors = []
    counts = {'z_index': 0, 'select': 0, 'inline_svg': 0, 'hardcoded_hex': 0}
    details = {key: [] for key in counts}

    for path in iter_files():
        name = rel(path)
        with open(path, encoding='utf-8', errors='ignore') as fh:
            text = fh.read()
        lines = text.replace('\r\n', '\n').split('\n')
        comment_state = {'css': False, 'html': False}

        for index, raw_line in enumerate(lines):
            # 先剥离注释（CSS/JS 块注释、模板 HTML 注释、行注释），注释文案不参与任何判定
            line = strip_block_comments(raw_line, comment_state)
            # 注释行跳过：文档里引用约定写法（如「不写 transition: all」）不应被判定为违规
            stripped = line.strip()
            if stripped.startswith(('*', '/*', '//')):
                continue
            if CONFIRM_RE.search(line):
                context = '\n'.join(lines[max(0, index - EXEMPT_LOOKBACK): index + 1])
                if EXEMPT_MARK not in context:
                    hard_errors.append(
                        '%s:%d 使用 window.confirm/alert，请改用 @common/ui/confirm 的 confirm()'
                        % (name, index + 1)
                    )
            if TRANSITION_ALL_RE.search(line):
                hard_errors.append(
                    '%s:%d transition: all，请显式列出过渡属性' % (name, index + 1)
                )
            if Z_INDEX_RE.search(line):
                counts['z_index'] += 1
                details['z_index'].append('%s:%d' % (name, index + 1))
            if SELECT_RE.search(line):
                counts['select'] += 1
                details['select'].append('%s:%d' % (name, index + 1))
            if name not in SVG_ASSET_FILES and INLINE_SVG_RE.search(line):
                counts['inline_svg'] += 1
                details['inline_svg'].append('%s:%d' % (name, index + 1))
            if name not in HEX_EXEMPT_FILES:
                hits = len(HEX_RE.findall(line))
                if hits:
                    counts['hardcoded_hex'] += hits
                    details['hardcoded_hex'].append('%s:%d' % (name, index + 1))

    return hard_errors, counts, details


def load_baseline():
    if not os.path.exists(BASELINE):
        return None
    with open(BASELINE, encoding='utf-8') as fh:
        return json.load(fh)


def save_baseline(counts):
    with open(BASELINE, 'w', encoding='utf-8') as fh:
        json.dump(counts, fh, ensure_ascii=False, indent=2, sort_keys=True)
        fh.write('\n')


def main():
    update = '--update' in sys.argv[1:]
    hard_errors, counts, details = scan()

    if update:
        save_baseline(counts)
        print('[UI 约定门禁] 基线已更新：%s' % json.dumps(counts, ensure_ascii=False, sort_keys=True))
        return 0 if not hard_errors else 1

    baseline = load_baseline()
    regressions = []
    improvements = []
    if baseline:
        for key, current in counts.items():
            previous = int(baseline.get(key, 0))
            if current > previous:
                regressions.append((key, previous, current))
            elif current < previous:
                improvements.append((key, previous, current))

    labels = {
        'z_index': 'z-index 数字魔数',
        'select': '原生 <select>',
        'inline_svg': '内联 <svg>',
        'hardcoded_hex': '硬编码十六进制色值',
    }

    print('[UI 约定门禁] 指标：')
    for key, current in counts.items():
        previous = int((baseline or {}).get(key, current))
        mark = '=' if current == previous else ('↑' if current > previous else '↓')
        print('  %-16s 当前 %4d · 基线 %4d %s' % (labels[key], current, previous, mark))

    if improvements:
        print('[提示] 以下指标低于基线，可运行 --update 收紧基线：')
        for key, previous, current in improvements:
            print('  %s：%d → %d' % (labels[key], previous, current))

    if regressions:
        print('[失败] 以下指标相对基线回退：')
        for key, previous, current in regressions:
            print('  %s：%d → %d（+%d）' % (labels[key], previous, current, current - previous))
            for item in details[key][:5]:
                print('    · %s' % item)

    if hard_errors:
        print('[失败] 硬约定违规 %d 处：' % len(hard_errors))
        for item in hard_errors[:20]:
            print('  · %s' % item)

    if hard_errors or regressions:
        print('\n结论：UI 约定门禁未通过（新增代码请遵循 Docs/Guide/dev-conventions.md「UI 原语约定」）')
        return 1

    print('\n结论：UI 约定门禁通过')
    return 0


if __name__ == '__main__':
    sys.exit(main())
