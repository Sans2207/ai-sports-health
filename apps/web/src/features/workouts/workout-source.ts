/**
 * 运动记录的「来源」文案。
 *
 * `WorkoutSession.source` 是数据来源标记，不是设备名本身：
 *   manual    → 手动录入
 *   mifitness → 从小米 MiFitness 导出导入（设备是小米手环）
 *   gpx       → GPX / TCX / FIT 轨迹文件
 *   ai        → AI 从对话里识别后写入
 *
 * 手机屏幕窄，列表里只给一个短词；拿不准的来源照原样显示，不猜设备型号。
 */
export function workoutSourceLabel(source: string | null | undefined): string | null {
  switch (source) {
    case 'mifitness':
      return '小米手环';
    case 'gpx':
      return '轨迹导入';
    case 'manual':
      return '手动';
    case 'ai':
      return 'AI';
    default:
      return source ? source : null;
  }
}

/** 需要给「导入 / 非手录」打标记的来源（列表里会淡显，提醒不是手记的） */
export function isImportedSource(source: string | null | undefined): boolean {
  return source === 'mifitness' || source === 'gpx';
}
