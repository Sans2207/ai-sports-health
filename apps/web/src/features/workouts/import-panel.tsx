'use client';

/**
 * 文件导入面板（规格第 9 章 / §3.1 导入）
 *
 * 流程：选文件 → **分析预览**（adapter 识别 + 前 20 行 + 新增/跳过统计）→ 确认导入。
 *  - 支持：小米 MiFitness CSV（sport_record / fitness_data / aggregated_fitness / profile）
 *  - 不支持：GPX / TCX / KML / FIT 轨迹（规格 A6 属 P2），界面上明确写出，不假装支持
 */

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { CheckCircle2, FileWarning, Loader2, Upload } from 'lucide-react';
import { formatDuration } from '@ash/core/format/index';
import { getSportLabel } from '@ash/core/domain/index';
import { Badge, Button, Card, CardHeader, EmptyState, InlineNote, NumberStat, cn } from '@ash/ui';
import { newIdempotencyKey } from '@/lib/utils';

interface PreviewRow {
  index: number;
  sportType?: string;
  rawSportType?: string;
  known?: boolean;
  date?: string;
  timezone?: string;
  durationS?: number | null;
  distanceKm?: number | null;
  calories?: number | null;
  avgHr?: number | null;
  trainLoad?: number | null;
  deviceId?: string;
  metric?: string;
  ts?: string;
  label?: string;
  detail?: string;
}

interface ImportResult {
  adapter: string;
  filename: string;
  supported: boolean;
  totalRows: number;
  parsedRows: number;
  parseErrors: number;
  preview: PreviewRow[];
  willInsert: number;
  willSkip: number;
  message: string;
  unknownTypes?: string[];
  imported?: { inserted: number; skipped: number; parseErrors: number; batchId: number };
}

const ADAPTER_LABELS: Record<string, string> = {
  mifitness_sport: 'MiFitness 运动记录',
  mifitness_fitness: 'MiFitness 原始采样',
  mifitness_aggregated: 'MiFitness 日聚合',
  mifitness_profile: 'MiFitness 档案',
  unsupported_gps: 'GPX / TCX / KML / FIT（暂不支持）',
  unknown: '无法识别的文件',
};

export function ImportPanel() {
  const router = useRouter();
  const inputRef = React.useRef<HTMLInputElement>(null);
  const [file, setFile] = React.useState<File | null>(null);
  const [analyzing, setAnalyzing] = React.useState(false);
  const [importing, setImporting] = React.useState(false);
  const [analysis, setAnalysis] = React.useState<ImportResult | null>(null);
  const [imported, setImported] = React.useState<ImportResult | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  function reset() {
    setAnalysis(null);
    setImported(null);
    setError(null);
  }

  async function postForm(
    url: string,
    withIdempotency: boolean,
  ): Promise<ImportResult | { error: string }> {
    if (!file) return { error: '请先选择文件' };
    const form = new FormData();
    form.append('file', file);
    const headers: Record<string, string> = {};
    if (withIdempotency) headers['Idempotency-Key'] = newIdempotencyKey();

    const response = await fetch(url, { method: 'POST', body: form, headers });
    const payload = (await response.json().catch(() => null)) as
      { data: ImportResult } | { error: { message: string } } | null;

    if (!response.ok || !payload || 'error' in payload) {
      const message =
        payload && 'error' in payload ? payload.error.message : `请求失败（${response.status}）`;
      return { error: message };
    }
    return payload.data;
  }

  async function analyze() {
    setAnalyzing(true);
    reset();
    const result = await postForm('/api/workouts/import?dryRun=1', false);
    setAnalyzing(false);
    if ('error' in result) {
      setError(result.error);
      return;
    }
    setAnalysis(result);
  }

  async function confirmImport() {
    setImporting(true);
    const result = await postForm('/api/workouts/import', true);
    setImporting(false);
    if ('error' in result) {
      setError(result.error);
      return;
    }
    setImported(result);
    router.refresh();
  }

  const showsSportTable = analysis?.adapter === 'mifitness_sport';
  const showsSampleTable =
    analysis?.adapter === 'mifitness_fitness' || analysis?.adapter === 'mifitness_aggregated';

  return (
    <div className="space-y-4">
      {/* ---------- 选文件 ---------- */}
      <Card>
        <CardHeader title="选择文件" />
        <label
          className={cn(
            'flex min-h-tap cursor-pointer flex-col items-center justify-center gap-2 rounded-md border border-dashed border-line bg-canvas px-4 py-8 text-center',
            'transition-colors duration-fast hover:bg-line/40',
          )}
        >
          <Upload className="h-6 w-6 text-ink-3" strokeWidth={1.5} aria-hidden />
          <span className="text-200 font-medium text-ink">{file ? file.name : '点击选择文件'}</span>
          <span className="text-100 text-ink-3">支持 .gpx .tcx .kml .kmz .fit .csv</span>
          <input
            ref={inputRef}
            type="file"
            accept=".csv,.txt,.gpx,.tcx,.kml,.fit"
            className="hidden"
            onChange={(e) => {
              const picked = e.target.files?.[0] ?? null;
              setFile(picked);
              reset();
            }}
          />
        </label>

        <div className="mt-3 flex items-center gap-2">
          <Button onClick={() => void analyze()} disabled={!file || analyzing}>
            {analyzing ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
            分析预览
          </Button>
          {file ? (
            <Button
              variant="ghost"
              onClick={() => {
                setFile(null);
                if (inputRef.current) inputRef.current.value = '';
                reset();
              }}
            >
              清除
            </Button>
          ) : null}
        </div>

        {error ? (
          <InlineNote className="mt-3" tone="danger">
            {error}
          </InlineNote>
        ) : null}
      </Card>

      {/* ---------- 分析结果 ---------- */}
      {analysis ? (
        <Card>
          <CardHeader
            title="分析预览"
            action={
              <Badge tone={analysis.supported ? 'accent' : 'danger'}>
                {ADAPTER_LABELS[analysis.adapter] ?? analysis.adapter}
              </Badge>
            }
          />

          {analysis.supported ? null : <InlineNote tone="danger">{analysis.message}</InlineNote>}

          {analysis.supported ? (
            <>
              <div className="mt-3 grid grid-cols-2 gap-4 sm:grid-cols-4">
                <NumberStat label="文件行数" value={analysis.totalRows} size="sm" />
                <NumberStat label="可解析" value={analysis.parsedRows} size="sm" tone="intake" />
                <NumberStat label="将新增" value={analysis.willInsert} size="sm" tone="key" />
                <NumberStat
                  label="将跳过"
                  value={analysis.willSkip}
                  size="sm"
                  tone={analysis.willSkip > 0 ? 'kcal' : 'ink'}
                />
              </div>

              {analysis.unknownTypes && analysis.unknownTypes.length > 0 ? (
                <InlineNote className="mt-3" tone="warning">
                  未登记的运动类型：{analysis.unknownTypes.join('、')}
                </InlineNote>
              ) : null}

              {analysis.preview.length > 0 ? (
                <div className="mt-3 overflow-x-auto">
                  <p className="mb-1 text-100 text-ink-3">前 {analysis.preview.length} 行预览</p>
                  <table className="w-full text-100">
                    <thead>
                      <tr className="text-left text-ink-3">
                        <th className="py-1.5 pr-2 font-medium">#</th>
                        {showsSportTable ? (
                          <>
                            <th className="py-1.5 pr-2 font-medium">类型</th>
                            <th className="py-1.5 pr-2 font-medium">日期</th>
                            <th className="py-1.5 pr-2 text-right font-medium">时长</th>
                            <th className="py-1.5 pr-2 text-right font-medium">距离</th>
                            <th className="py-1.5 pr-2 text-right font-medium">消耗</th>
                            <th className="py-1.5 pr-2 text-right font-medium">心率</th>
                            <th className="py-1.5 text-right font-medium">负荷</th>
                          </>
                        ) : showsSampleTable ? (
                          <>
                            <th className="py-1.5 pr-2 font-medium">设备</th>
                            <th className="py-1.5 pr-2 font-medium">指标</th>
                            <th className="py-1.5 font-medium">时间</th>
                          </>
                        ) : (
                          <>
                            <th className="py-1.5 pr-2 font-medium">条目</th>
                            <th className="py-1.5 font-medium">说明</th>
                          </>
                        )}
                      </tr>
                    </thead>
                    <tbody>
                      {analysis.preview.map((row) => (
                        <tr key={row.index} className="border-t border-line">
                          <td className="tnum py-1.5 pr-2 text-ink-3">{row.index}</td>
                          {showsSportTable ? (
                            <>
                              <td className="py-1.5 pr-2">
                                {row.known === false ? (
                                  <Badge tone="neutral">{row.sportType}</Badge>
                                ) : (
                                  getSportLabel(row.sportType ?? '')
                                )}
                              </td>
                              <td className="tnum py-1.5 pr-2">{row.date}</td>
                              <td className="tnum py-1.5 pr-2 text-right">
                                {formatDuration(row.durationS ?? 0, 'short')}
                              </td>
                              <td className="tnum py-1.5 pr-2 text-right">
                                {row.distanceKm ?? '--'}
                              </td>
                              <td className="tnum py-1.5 pr-2 text-right">
                                {row.calories ?? '--'}
                              </td>
                              <td className="tnum py-1.5 pr-2 text-right">{row.avgHr ?? '--'}</td>
                              <td className="tnum py-1.5 text-right">{row.trainLoad ?? '--'}</td>
                            </>
                          ) : showsSampleTable ? (
                            <>
                              <td className="py-1.5 pr-2">{row.deviceId}</td>
                              <td className="py-1.5 pr-2">{row.metric}</td>
                              <td className="tnum py-1.5">{row.ts}</td>
                            </>
                          ) : (
                            <>
                              <td className="py-1.5 pr-2">{row.label}</td>
                              <td className="py-1.5">{row.detail}</td>
                            </>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : null}

              <div className="mt-4 flex items-center gap-3">
                <Button
                  onClick={() => void confirmImport()}
                  disabled={importing || analysis.willInsert === 0}
                >
                  {importing ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
                  确认导入 {analysis.willInsert > 0 ? `（${analysis.willInsert} 条）` : ''}
                </Button>
              </div>
            </>
          ) : (
            <EmptyState
              icon={<FileWarning className="h-7 w-7" strokeWidth={1.5} />}
              title="这个文件暂时导不了"
              description="目前只认这几家导出的格式（见上方说明）；可以先导出一份标准 CSV 再试。"
            />
          )}
        </Card>
      ) : null}

      {/* ---------- 导入结果 ---------- */}
      {imported?.imported ? (
        <Card>
          <CardHeader title="导入完成" />
          <div className="flex items-center gap-6">
            <CheckCircle2 className="h-8 w-8 text-intake" strokeWidth={1.5} aria-hidden />
            <div className="grid flex-1 grid-cols-3 gap-4">
              <NumberStat label="新增" value={imported.imported.inserted} size="sm" tone="intake" />
              <NumberStat
                label="跳过"
                value={imported.imported.skipped + imported.imported.parseErrors}
                size="sm"
                tone="ink"
              />
              <NumberStat label="批次号" value={imported.imported.batchId} size="sm" />
            </div>
          </div>
        </Card>
      ) : null}
    </div>
  );
}
