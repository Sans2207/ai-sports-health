/**
 * 一次性演示数据导入：给**页面实际读取的账号**铺 4 周拟真力量训练。
 *
 * ⚠️ 踩过的坑：一开始写死了 `me@example.com`（id=1），结果页面完全没变化。
 * 原因是免登录模式解析出的身份不是"库里第一个账号"，而是
 * `resolveUserId()` 挑的那个（这里实际是 test-owner@ash.local, id=11）。
 * 教训：**先确认页面到底读哪个 userId**（用 /api/debug-workouts 或直接查
 * 某条已在页面上显示的记录的 userId），再决定往哪个账号写数据。
 * 现在改成按 email 环境变量指定，默认写当前真正生效的账号。
 *
 * 造数据的几条原则（不是随机生成，是照着真实训练者的样子写）：
 *  ① **渐进超负荷**：同一动作的重量/次数逐周上升，不是每周一样重。
 *  ② **肌群覆盖有侧重**：胸背为主、腿其次、手臂腹肌补量 —— 这样热力图才有
 *     "暖/凉"的层次，能验证归一化上色是否真的在按容量分档。
 *  ③ **每天不重复同一动作**，且同一肌群不连续两天练（真实恢复节奏）。
 *  ④ **RIR 递减**：越接近力竭 RIR 越小，这是真实记录的痕迹。
 *  ⑤ 日期覆盖近 28 天，保证"本周"和"ACWR 负荷比"都能算出有意义的值。
 *
 * 幂等：先删掉本脚本自己写过的记录（按 notes 前缀识别），再重写。
 *
 * 用法：
 *   node --env-file=../../.env _import-demo.ts                    # 默认账号
 *   DEMO_EMAIL=xxx@yyy _import-demo.ts                            # 指定账号
 */

import { prisma } from './src/index.ts';

/** 默认写 test-owner@ash.local —— 这是免登录模式下页面真正读取的账号（实测确认） */
const OWNER_EMAIL = process.env.DEMO_EMAIL ?? 'test-owner@ash.local';
const TAG = '[demo]';

type Plan = {
  /** 距今天几天前（0 = 今天） */
  daysAgo: number;
  /** 课次标题 */
  title: string;
  /** [动作 id, 组数, 基础重量 kg, 基础次数] */
  items: Array<[number, number, number, number]>;
};

/**
 * 4 周 12 次课。按"推 / 拉 / 腿"三分化循环，每周 3 练。
 * 重量按周递增（第 1 周 → 第 4 周约 +10%），代表渐进超负荷。
 */
function buildPlan(): Plan[] {
  const sessions: Plan[] = [];
  const weeks = [
    { start: 25, bump: 0 },
    { start: 18, bump: 5 },
    { start: 11, bump: 10 },
    { start: 4, bump: 15 },
  ];

  // 三种课型：推（胸肩三头）/ 拉（背二头）/ 腿（腿臀小腿）
  const templates: Array<{ title: string; items: Array<[number, number, number, number]> }> = [
    {
      title: '推：胸肩三头',
      items: [
        [4, 4, 60, 8], // 杠铃卧推
        [5, 3, 22, 10], // 上斜哑铃卧推
        [13, 3, 35, 10], // 站姿杠铃推举
        [14, 3, 8, 15], // 哑铃侧平举
        [16, 3, 25, 12], // 绳索三头下压
      ],
    },
    {
      title: '拉：背二头',
      items: [
        [3, 4, 80, 6], // 硬拉
        [10, 3, 0, 8], // 引体向上（自重）
        [11, 3, 50, 10], // 杠铃划船
        [12, 3, 45, 12], // 高位下拉
        [15, 3, 12, 12], // 哑铃弯举
      ],
    },
    {
      title: '腿：腿臀小腿',
      items: [
        [6, 4, 90, 8], // 杠铃深蹲
        [9, 3, 140, 12], // 腿举
        [8, 3, 70, 10], // 罗马尼亚硬拉
        [17, 3, 0, 20], // 卷腹
        [19, 3, 40, 15], // 站姿提踵
      ],
    },
  ];

  for (const w of weeks) {
    // 每周三练：第 1/3/5 天（间隔一天恢复）
    const offsets = [w.start, w.start - 2, w.start - 4];
    offsets.forEach((daysAgo, idx) => {
      if (daysAgo < 0) return;
      const t = templates[idx % templates.length];
      sessions.push({
        daysAgo,
        title: `${t.title}（第 ${Math.round((25 - w.start) / 7) + 1} 周）`,
        items: t.items.map(
          ([id, sets, kg, reps]) =>
            // 重量随周次递增；自重动作（kg=0）保持 0，改用次数递增
            [id, sets, kg === 0 ? 0 : kg + w.bump, kg === 0 ? reps + w.bump / 5 : reps] as [
              number,
              number,
              number,
              number,
            ],
        ),
      });
    });
  }
  return sessions;
}

/** 当天 19:00（本地时区），避免"凌晨训练"这种不真实的记录 */
function at19(daysAgo: number): Date {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  d.setHours(19, 0, 0, 0);
  return d;
}

async function main() {
  const user = await prisma.user.findUnique({ where: { email: OWNER_EMAIL }, select: { id: true } });
  if (!user) throw new Error(`找不到账号 ${OWNER_EMAIL}`);

  // 幂等：删掉本脚本写过的（entries / sets 靠级联删除）
  const old = await prisma.workoutSession.findMany({
    where: { userId: user.id, notes: { startsWith: TAG } },
    select: { id: true },
  });
  if (old.length) {
    await prisma.workoutSession.deleteMany({ where: { id: { in: old.map((o) => o.id) } } });
    console.log(`清理旧演示记录 ${old.length} 条`);
  }

  const plan = buildPlan();
  let created = 0;
  let skipped = 0;
  let totalVolume = 0;

  for (const s of plan) {
    const startAt = at19(s.daysAgo);
    /**
     * ⚠️ `workoutSession` 上有唯一约束 (user_id, start_at, sport_type)。
     * 目标账号（test-owner）本身已有 248 条历史记录，很可能在同一天同一时刻
     * 已经有一条 strength_training → 直接 create 会抛 P2002。
     * 这里先探测：若冲突就**往后挪 1 小时**再试，最多挪 4 次；
     * 仍然冲突才跳过（说明那天确实排满了）。
     */
    let placed: Date | null = null;
    for (let bump = 0; bump < 4; bump += 1) {
      const candidate = new Date(startAt.getTime() + bump * 3600_000);
      const clash = await prisma.workoutSession.findFirst({
        where: { userId: user.id, startAt: candidate, sportType: 'strength_training' },
        select: { id: true },
      });
      if (!clash) {
        placed = candidate;
        break;
      }
    }
    if (!placed) {
      skipped += 1;
      continue;
    }

    const entries = s.items.map(([exerciseId, setCount, baseKg, baseReps], i) => {
      // 组内递减：同一动作从轻到重、次数从多到少，像真实的热身→正式组
      const sets = Array.from({ length: setCount }, (_, k) => {
        const isWarmup = k === 0 && i === 0; // 只有第一动作的第一组算热身
        const step = k - (setCount - 1) / 2; // 以中位为轴
        const weightKg = baseKg === 0 ? 0 : Math.max(0, baseKg + step * 5);
        const reps = Math.max(3, Math.round(baseReps - step * 1.5));
        return {
          setIndex: k + 1,
          weightKg,
          reps,
          rir: Math.max(0, 3 - k),
          isWarmup,
        };
      });
      const vol = sets.filter((x) => !x.isWarmup).reduce((a, x) => a + x.weightKg * x.reps, 0);
      totalVolume += vol;
      return {
        exerciseId,
        order: i + 1,
        sets: { create: sets },
      };
    });

    await prisma.workoutSession.create({
      data: {
        userId: user.id,
        sportType: 'strength_training',
        startAt: placed,
        endAt: new Date(placed.getTime() + 3600_000),
        timezone: 'Asia/Shanghai',
        durationS: 3600,
        calories: 320 + Math.round(Math.random() * 80),
        avgHr: 118,
        maxHr: 152,
        source: 'manual',
        notes: `${TAG} ${s.title}`,
        entries: { create: entries },
      },
    });
    created += 1;
  }

  console.log(`✓ 新建力量训练 ${created} 次，总容量约 ${Math.round(totalVolume / 1000)} 吨`);
  if (skipped) console.log(`· 跳过 ${skipped} 次（该时段已排满）`);

  // 顺带补几条体重记录（身体页要看趋势）
  const existingBody = await prisma.bodyMeasurement.count({ where: { userId: user.id } });
  if (existingBody < 5) {
    const rows = Array.from({ length: 8 }, (_, i) => {
      const d = new Date();
      d.setDate(d.getDate() - 7 * (7 - i));
      // 字段是 `date`（@db.Date，只存日期），不是 measuredAt
      return {
        userId: user.id,
        date: new Date(d.getFullYear(), d.getMonth(), d.getDate()),
        weightKg: Math.round((72.4 - i * 0.35 + (Math.random() - 0.5) * 0.3) * 10) / 10,
        bodyFatPct: Math.round((20.5 - i * 0.22) * 10) / 10,
      };
    });
    await prisma.bodyMeasurement.createMany({ data: rows, skipDuplicates: true });
    console.log(`✓ 补体重记录 ${rows.length} 条（72.4 → 约 70 kg 的趋势）`);
  } else {
    console.log(`· 已有体重记录 ${existingBody} 条，跳过`);
  }

  await prisma.$disconnect();
}

main().catch(async (e) => {
  console.error(e);
  await prisma.$disconnect();
  process.exit(1);
});
