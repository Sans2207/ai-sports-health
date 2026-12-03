'use client';

/**
 * 批量导入（规格 §3.4 D3 批量导入、§11.9 `/recipes/import/bulk`）
 *
 * 当前后端没有单独的批量端点，这里采用「本地解析成多条草稿 → 逐条调 POST /api/recipes」的方式：
 *  - 粘贴文本：多条菜谱之间用一行 `---` 分隔
 *  - 或直接粘贴一个 JSON 数组：[{ name, servings, ingredients, steps }]
 *  - 也支持选择 .txt / .json 文件
 *
 * 每条菜谱单独反馈成功/失败，失败不阻断其它条。
 */

import * as React from 'react';
import Link from 'next/link';
import { CheckCircle2, FileUp, Loader2, Save, Upload, XCircle } from 'lucide-react';
import { Badge, Button, Card, CardHeader, InlineNote, MetaRow, NumberStat, Textarea } from '@ash/ui';
import { fetchJson, newIdempotencyKey } from '@/lib/utils';

interface Draft {
  key: string;
  name: string;
  servings: number;
  ingredients: string[];
  steps: string[];
  status: 'pending' | 'saving' | 'ok' | 'fail';
  message?: string;
}

const SAMPLE = `番茄炒蛋
份数: 2
- 3 个 鸡蛋
- 2 个 番茄
- 1 勺 食用油
做法:
1. 番茄切块，鸡蛋打散
2. 热锅下油炒蛋，盛出
3. 下番茄炒出汁，回锅鸡蛋翻匀

---
燕麦牛奶早餐碗
份数: 1
- 40 克 燕麦片
- 250 毫升 牛奶
做法:
1. 燕麦加牛奶煮 3 分钟
2. 铺上香蕉片`;

let bulkSeq = 0;
function nextBulkKey(): string {
  bulkSeq += 1;
  return `draft-${bulkSeq}`;
}

/** 文本 → 多条草稿：以 `---` 分块，块内首行为菜名，`-` 行为食材，数字行或「做法」之后为步骤 */
function parseText(text: string): Draft[] {
  const blocks = text
    .split(/^\s*-{3,}\s*$/m)
    .map((block) => block.trim())
    .filter(Boolean);

  return blocks.map((block) => {
    const lines = block.split('\n').map((line) => line.trim());
    const name = lines[0] ?? '未命名菜谱';
    const ingredients: string[] = [];
    const steps: string[] = [];
    let inSteps = false;
    let servings = 1;

    for (const line of lines.slice(1)) {
      if (!line) continue;
      const servingMatch = /^(份数|servings)\s*[:：]\s*(\d+)/i.exec(line);
      if (servingMatch) {
        servings = Number(servingMatch[2]) || 1;
        continue;
      }
      if (/^(做法|步骤|instructions|steps)\s*[:：]?$/i.test(line)) {
        inSteps = true;
        continue;
      }
      if (/^[-*]\s+/.test(line)) {
        ingredients.push(line.replace(/^[-*]\s+/, ''));
        continue;
      }
      if (/^\d+[.、)]\s*/.test(line)) {
        steps.push(line.replace(/^\d+[.、)]\s*/, ''));
        inSteps = true;
        continue;
      }
      if (inSteps) steps.push(line);
      else ingredients.push(line);
    }

    const cleanedName = name.replace(/^#+\s*/, '').replace(/[*_`]/g, '').trim() || '未命名菜谱';
    return { key: nextBulkKey(), name: cleanedName, servings, ingredients, steps, status: 'pending' };
  });
}

/** JSON 数组 → 草稿；不是数组就回退到文本解析 */
function parseInput(text: string): Draft[] {
  const trimmed = text.trim();
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      const rows = Array.isArray(parsed) ? parsed : [parsed];
      const drafts = rows
        .map((row) => (typeof row === 'object' && row !== null ? (row as Record<string, unknown>) : null))
        .filter((row): row is Record<string, unknown> => row !== null)
        .map((row) => {
          const name = typeof row.name === 'string' && row.name.trim() ? row.name.trim() : '未命名菜谱';
          const servings = Number(row.servings) > 0 ? Number(row.servings) : 1;
          const ingredients = Array.isArray(row.ingredients)
            ? row.ingredients.map((x) => (typeof x === 'string' ? x : JSON.stringify(x)))
            : [];
          const steps = Array.isArray(row.steps) ? row.steps.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))) : [];
          return { key: nextBulkKey(), name, servings, ingredients, steps, status: 'pending' as const };
        });
      if (drafts.length > 0) return drafts;
    } catch {
      // 落到文本解析
    }
  }
  return parseText(text);
}

export function RecipeImportBulk() {
  const [text, setText] = React.useState('');
  const [drafts, setDrafts] = React.useState<Draft[]>([]);
  const [running, setRunning] = React.useState(false);
  const [feedback, setFeedback] = React.useState<string | null>(null);

  function parse() {
    const parsed = parseInput(text);
    setDrafts(parsed);
    setFeedback(parsed.length === 0 ? '没有解析出内容，每道菜之间用一行 --- 分隔' : null);
  }

  function handleFile(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const content = typeof reader.result === 'string' ? reader.result : '';
      setText(content);
      setDrafts(parseInput(content));
    };
    reader.readAsText(file);
  }

  async function saveOne(draft: Draft) {
    const result = await fetchJson<{ data: { name: string } }>('/api/recipes', {
      method: 'POST',
      headers: { 'Idempotency-Key': newIdempotencyKey() },
      body: JSON.stringify({
        name: draft.name,
        servings: draft.servings,
        source: 'import',
        ingredients: draft.ingredients.map((line) => ({ originalText: line })),
        steps: draft.steps.length > 0 ? draft.steps : [draft.name],
      }),
    });
    if ('error' in result) {
      return { status: 'fail' as const, message: result.error.message };
    }
    return { status: 'ok' as const, message: '已保存' };
  }

  async function saveAll() {
    if (drafts.length === 0) return;
    setRunning(true);
    setFeedback(null);

    for (const draft of drafts) {
      setDrafts((prev) => prev.map((d) => (d.key === draft.key ? { ...d, status: 'saving' } : d)));
      const outcome = await saveOne(draft);
      setDrafts((prev) =>
        prev.map((d) => (d.key === draft.key ? { ...d, status: outcome.status, message: outcome.message } : d)),
      );
    }

    setRunning(false);
  }

  const okCount = drafts.filter((d) => d.status === 'ok').length;
  const failCount = drafts.filter((d) => d.status === 'fail').length;

  return (
    <div className="space-y-3 lg:space-y-4">
      {/* ---------- 1. 输入 ---------- */}
      <Card>
        <CardHeader
          title="批量导入"
          action={
            <label className="inline-flex min-h-9 cursor-pointer items-center gap-2 rounded-pill bg-canvas px-3 text-100 text-ink-2 hover:bg-line">
              <FileUp className="h-4 w-4" strokeWidth={1.5} aria-hidden />
              选择文件
              <input type="file" accept=".txt,.json,.md" className="hidden" onChange={handleFile} />
            </label>
          }
        />
        <Textarea
          rows={10}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="每道菜之间用一行 --- 分隔"
          aria-label="批量菜谱文本"
        />
        <div className="mt-3 flex flex-wrap gap-2">
          <Button variant="outline" onClick={parse}>
            <Upload className="h-4 w-4" aria-hidden />
            解析成草稿
          </Button>
          <Button
            variant="ghost"
            onClick={() => {
              setText(SAMPLE);
              setDrafts(parseInput(SAMPLE));
            }}
          >
            填入示例
          </Button>
        </div>
      </Card>

      {/* ---------- 2. 预览 ---------- */}
      {drafts.length > 0 ? (
        <Card>
          <CardHeader
            title="待保存"
            action={
              <Button size="sm" onClick={() => void saveAll()} disabled={running}>
                {running ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Save className="h-4 w-4" aria-hidden />}
                全部保存
              </Button>
            }
          />
          <div className="grid grid-cols-3 gap-4">
            <NumberStat label="草稿" value={drafts.length} unit="条" size="sm" />
            <NumberStat label="已保存" dot="var(--c-intake)" tone="intake" value={okCount} unit="条" size="sm" />
            <NumberStat label="失败" tone={failCount > 0 ? 'danger' : 'ink'} over={failCount > 0} value={failCount} unit="条" size="sm" />
          </div>

          <ul className="mt-3 space-y-2">
            {drafts.map((draft) => (
              <li key={draft.key} className="rounded-md bg-canvas px-3 py-2.5">
                <div className="flex items-center justify-between gap-3">
                  <span className="min-w-0 truncate text-200 font-medium text-ink">{draft.name}</span>
                  {draft.status === 'ok' ? (
                    <Badge tone="intake">
                      <CheckCircle2 className="mr-1 h-3 w-3" aria-hidden />
                      已保存
                    </Badge>
                  ) : draft.status === 'fail' ? (
                    <Badge tone="danger">
                      <XCircle className="mr-1 h-3 w-3" aria-hidden />
                      失败
                    </Badge>
                  ) : draft.status === 'saving' ? (
                    <Badge tone="neutral">
                      <Loader2 className="mr-1 h-3 w-3 animate-spin" aria-hidden />
                      保存中
                    </Badge>
                  ) : (
                    <Badge tone="neutral">待保存</Badge>
                  )}
                </div>
                <MetaRow items={[`${draft.servings} 份`, `${draft.ingredients.length} 项食材`, `${draft.steps.length} 步`, draft.message]} />
              </li>
            ))}
          </ul>

          {failCount > 0 && okCount === 0 ? (
            <InlineNote className="mt-3" tone="danger">
              全部保存失败
            </InlineNote>
          ) : null}

          {okCount > 0 ? (
            <div className="mt-3">
              <Button asChild>
                <Link href="/recipes">去菜谱库查看</Link>
              </Button>
            </div>
          ) : null}
        </Card>
      ) : null}

      {feedback ? <InlineNote tone="warning">{feedback}</InlineNote> : null}
    </div>
  );
}
