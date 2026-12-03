/**
 * 极简 XML 扫描器
 *
 * 为什么自己写：`packages/core` 的约定是**零运行时依赖**
 * （这样移动端、脚本、AI 工具都能直接复用），
 * 而 GPX / TCX / KML 都是结构规整的文档型 XML，用不着完整 DOM 实现。
 *
 * 支持范围（够覆盖轨迹文件，不做通用 XML）：
 *  - 带命名空间的标签（`trkpt`、`gpxtpx:hr`），按**本地名**匹配
 *  - 自闭合标签、属性（单双引号）、CDATA、注释、DOCTYPE、XML 声明
 *  - 实体解码（&amp; &lt; &gt; &quot; &apos; &#NN; &#xNN;）
 *
 * 不支持：DTD 实体扩展、内部实体、编码声明（调用方需保证传入的是 UTF-8 字符串）。
 */

export interface XmlNode {
  /** 本地名（去掉命名空间前缀，小写） */
  name: string;
  /** 属性表，键为小写的本地名 */
  attrs: Record<string, string>;
  children: XmlNode[];
  /** 直接文本内容（已解码、已 trim） */
  text: string;
}

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

/** 解码 XML 实体 */
export function decodeEntities(input: string): string {
  return input.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (match, entity: string) => {
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      const code = Number.parseInt(entity.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    if (entity.startsWith('#')) {
      const code = Number.parseInt(entity.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    return ENTITIES[entity.toLowerCase()] ?? match;
  });
}

/** 取本地名：去掉 `ns:` 前缀并转小写 */
function localName(raw: string): string {
  const colon = raw.indexOf(':');
  return (colon === -1 ? raw : raw.slice(colon + 1)).toLowerCase();
}

/** 解析属性串：`a="1" b='2'` */
function parseAttributes(source: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const pattern = /([^\s=/]+)\s*=\s*("([^"]*)"|'([^']*)')/g;

  let match: RegExpExecArray | null;
  while ((match = pattern.exec(source)) !== null) {
    const key = localName(match[1]!);
    const value = match[3] ?? match[4] ?? '';
    attrs[key] = decodeEntities(value);
  }

  return attrs;
}

/**
 * 解析 XML 为树。传入内容为空或根本不是 XML 时抛 `TrackParseError`（bad_format）。
 */
export function parseXml(source: string): XmlNode {
  const text = source.charCodeAt(0) === 0xfeff ? source.slice(1) : source;

  const root: XmlNode = { name: '#document', attrs: {}, children: [], text: '' };
  const stack: XmlNode[] = [root];
  let index = 0;

  while (index < text.length) {
    const lt = text.indexOf('<', index);

    if (lt === -1) {
      // 尾部纯文本
      const tail = text.slice(index).trim();
      if (tail) stack[stack.length - 1]!.text += decodeEntities(tail);
      break;
    }

    // 标签前的文本
    if (lt > index) {
      const chunk = text.slice(index, lt);
      // 只有非空白才记
      if (chunk.trim()) {
        stack[stack.length - 1]!.text += decodeEntities(chunk);
      }
    }

    // 注释 / CDATA / DOCTYPE / 处理指令
    if (text.startsWith('<!--', lt)) {
      const end = text.indexOf('-->', lt);
      index = end === -1 ? text.length : end + 3;
      continue;
    }
    if (text.startsWith('<![CDATA[', lt)) {
      const end = text.indexOf(']]>', lt);
      const content = text.slice(lt + 9, end === -1 ? text.length : end);
      stack[stack.length - 1]!.text += content;
      index = end === -1 ? text.length : end + 3;
      continue;
    }
    if (text.startsWith('<!', lt) || text.startsWith('<?', lt)) {
      const end = text.indexOf('>', lt);
      index = end === -1 ? text.length : end + 1;
      continue;
    }

    // 闭合标签
    if (text.startsWith('</', lt)) {
      const end = text.indexOf('>', lt);
      if (end === -1) break;
      const closing = localName(text.slice(lt + 2, end).trim());
      // 向上找到匹配的标签（容忍不严格嵌套）
      for (let i = stack.length - 1; i > 0; i--) {
        if (stack[i]!.name === closing) {
          stack.length = i;
          break;
        }
      }
      index = end + 1;
      continue;
    }

    // 开始标签
    const end = findTagEnd(text, lt);
    if (end === -1) break;

    const inner = text.slice(lt + 1, end).trim();
    const selfClosing = inner.endsWith('/');
    const body = selfClosing ? inner.slice(0, -1).trim() : inner;

    const spaceAt = body.search(/\s/);
    const rawName = spaceAt === -1 ? body : body.slice(0, spaceAt);
    const attrSource = spaceAt === -1 ? '' : body.slice(spaceAt + 1);

    const node: XmlNode = {
      name: localName(rawName),
      attrs: parseAttributes(attrSource),
      children: [],
      text: '',
    };

    stack[stack.length - 1]!.children.push(node);
    if (!selfClosing) stack.push(node);

    index = end + 1;
  }

  // 找到第一个真正的元素作为"根"
  const element = findFirstElement(root);
  if (!element) {
    throw new Error('文档里没有找到任何元素');
  }

  return element;
}

/** 找第一个非 #document 的元素 */
function findFirstElement(node: XmlNode): XmlNode | null {
  for (const child of node.children) {
    if (child.name !== '#document') return child;
  }
  return null;
}

/** 找标签名的结束 `>`，跳过引号内的 `>` */
function findTagEnd(text: string, from: number): number {
  let quote: string | null = null;

  for (let i = from + 1; i < text.length; i++) {
    const ch = text[i]!;
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '>') return i;
  }

  return -1;
}

/** 递归查找所有本地名匹配的节点 */
export function findAll(node: XmlNode, name: string): XmlNode[] {
  const out: XmlNode[] = [];

  const walk = (current: XmlNode) => {
    for (const child of current.children) {
      if (child.name === name) out.push(child);
      walk(child);
    }
  };

  walk(node);
  return out;
}

/** 递归查找第一个匹配节点（深度优先） */
export function findFirst(node: XmlNode, name: string): XmlNode | undefined {
  for (const child of node.children) {
    if (child.name === name) return child;
    const nested = findFirst(child, name);
    if (nested) return nested;
  }
  return undefined;
}

/** 直接子节点里查找（不递归） */
export function child(node: XmlNode, name: string): XmlNode | undefined {
  return node.children.find((c) => c.name === name);
}

/** 取属性（键用本地名） */
export function attr(node: XmlNode, name: string): string | undefined {
  return node.attrs[localName(name)];
}

/** 取节点文本（已解码并 trim） */
export function textOf(node: XmlNode | undefined): string {
  return node?.text.trim() ?? '';
}

/** 取数字属性，非法时返回 null */
export function numAttr(node: XmlNode, name: string): number | null {
  const raw = attr(node, name);
  if (raw === undefined || raw.trim() === '') return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}