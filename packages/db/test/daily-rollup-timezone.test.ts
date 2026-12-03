/**
 * 日汇总的**时区切分**测试
 *
 * ## 为什么必须有这个文件
 * `fn_materialize_daily_summary` 原来所有区间都写成 `p_date::TIMESTAMPTZ`。
 * 数据库跑在 UTC（实测 `show timezone` = Etc/UTC），于是"本地日"被当成
 * UTC 午夜 —— 每天**最后 8 小时**（北京 08:00-24:00）被算进前一天。
 *
 * 这个 bug 极难发现，因为：
 *   1. 不报错，日报只是数字偏小
 *   2. `_verify-daily-match.cjs` 一度显示"0 不一致"—— 它拿同一套错误区间
 *      对比两边，自己和自己当然一致
 *   3. 排查时如果 user_id 查错，会看到"全是 0"，更容易被带到别的方向
 *
 * 实测影响面：929 个日期里 **585 个步数会变**（例：31 → 4697）。
 *
 * 本文件把三件事钉死：
 *   1. 必须用 `AT TIME ZONE`，不能直接用 `p_date::TIMESTAMPTZ`
 *   2. 必须支持 p_timezone 参数（默认 Asia/Shanghai）
 *   3. 必须有 DROP 旧签名（否则升级过的库报 "is not unique"）
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const SQL = readFileSync(join(HERE, '..', 'sql', '004_functions.sql'), 'utf8');

/** 去掉注释，只检查真实代码（防"注释里写了、代码里没写"的假通过） */
const CODE = SQL.replace(/--[^\n]*/g, '');

/* ------------------------------------------------------------------ */
/* 1. 必须用 AT TIME ZONE                                              */
/* ------------------------------------------------------------------ */

test('日汇总必须用 AT TIME ZONE 把本地日翻译成绝对时刻', () => {
  assert.match(
    CODE,
    /AT\s+TIME\s+ZONE/i,
    '必须有 AT TIME ZONE —— 否则本地日会被当成服务器时区的午夜',
  );
});

test('必须显式算出当天起止区间（v_from / v_to）', () => {
  assert.match(CODE, /v_from\s*:=/i, '应有 v_from 变量赋值');
  assert.match(CODE, /v_to\s*:=/i, '应有 v_to 变量赋值');
  assert.match(CODE, /v_from\s+TIMESTAMPTZ/i, 'v_from 必须是 TIMESTAMPTZ');
  assert.match(CODE, /v_to\s+TIMESTAMPTZ/i, 'v_to 必须是 TIMESTAMPTZ');
});

test('🔴 不能再出现 p_date::TIMESTAMPTZ（这就是被修掉的写法）', () => {
  /*
   * 这是核心防回退断言。
   * `p_date::TIMESTAMPTZ` 把 DATE 直接转带时区类型，
   * Postgres 会用**服务器时区**解释它 —— 库是 UTC 就错 8 小时。
   */
  const bad = CODE.match(/p_date\s*::\s*TIMESTAMPTZ/gi);
  assert.equal(
    bad,
    null,
    `仍在使用 p_date::TIMESTAMPTZ（${bad?.length} 处）—— 会按服务器时区切日，丢掉本地日尾部数据`,
  );
});

test('🔴 不能再出现 (p_date + INTERVAL \'1 day\')::TIMESTAMPTZ', () => {
  const bad = CODE.match(/p_date\s*\+\s*INTERVAL\s*'1 day'/gi);
  assert.equal(bad, null, '仍用 p_date + INTERVAL 构造终点 —— 同样会按服务器时区解释');
});

/* ------------------------------------------------------------------ */
/* 2. 所有区间条件都走 v_from / v_to                                    */
/* ------------------------------------------------------------------ */

test('所有 ts 区间条件都使用 v_from / v_to（不能有漏网的）', () => {
  // 找出所有 "ts >= ..." 条件
  const fromCond = [...CODE.matchAll(/ts\s*>=\s*([^\n]+)/gi)].map((m) => m[1].trim());
  const toCond = [...CODE.matchAll(/ts\s*<\s*([^\n;]+)/gi)].map((m) => m[1].trim());

  assert.ok(fromCond.length >= 4, `区间下界条件应有 4+ 处，实际 ${fromCond.length}`);

  for (const cond of fromCond) {
    assert.match(cond, /^v_from/, `下界条件必须用 v_from，发现: ${cond}`);
  }
  for (const cond of toCond) {
    assert.match(cond, /^v_to/, `上界条件必须用 v_to，发现: ${cond}`);
  }
});

/* ------------------------------------------------------------------ */
/* 3. 时区参数                                                          */
/* ------------------------------------------------------------------ */

test('必须支持 p_timezone 参数且默认 Asia/Shanghai', () => {
  assert.match(CODE, /p_timezone\s+TEXT/i, '应有 p_timezone TEXT 参数');
  assert.match(
    CODE,
    /p_timezone\s+TEXT\s+DEFAULT\s+'Asia\/Shanghai'/i,
    '默认值必须是 Asia/Shanghai（本项目用户基准）',
  );
});

test('v_from / v_to 的赋值必须引用 p_timezone（不能硬编码时区）', () => {
  const fromLine = CODE.match(/v_from\s*:=[^;]+;/i)?.[0] ?? '';
  const toLine = CODE.match(/v_to\s*:=[^;]+;/i)?.[0] ?? '';

  assert.match(fromLine, /p_timezone/i, 'v_from 赋值必须用 p_timezone');
  assert.match(toLine, /p_timezone/i, 'v_to 赋值必须用 p_timezone');
});

/* ------------------------------------------------------------------ */
/* 4. 升级路径：必须 DROP 旧签名                                        */
/* ------------------------------------------------------------------ */

test('🔴 必须先 DROP 旧的两参数签名', () => {
  /*
   * `CREATE OR REPLACE FUNCTION` 只能替换参数列表相同的函数。
   * 加了 p_timezone 之后参数个数变了，会变成"新建一个重载"，
   * 库里同时存在两个版本 → 调用报
   *   `function fn_materialize_daily_summary(bigint, date) is not unique`
   *
   * 这个坑只在**已升级过的库**上出现（新库没事），
   * 所以特别容易漏 —— 本机就是踩了之后才补上。
   */
  assert.match(
    CODE,
    /DROP\s+FUNCTION\s+IF\s+EXISTS\s+fn_materialize_daily_summary\s*\(\s*BIGINT\s*,\s*DATE\s*\)/i,
    '必须有 DROP FUNCTION IF EXISTS fn_materialize_daily_summary(BIGINT, DATE)',
  );
});

test('DROP 必须在 CREATE 之前（顺序不能反）', () => {
  const dropIdx = CODE.search(/DROP\s+FUNCTION\s+IF\s+EXISTS\s+fn_materialize_daily_summary/i);
  const createIdx = CODE.search(/CREATE\s+OR\s+REPLACE\s+FUNCTION\s+fn_materialize_daily_summary/i);

  assert.ok(dropIdx >= 0, '找不到 DROP');
  assert.ok(createIdx >= 0, '找不到 CREATE');
  assert.ok(dropIdx < createIdx, 'DROP 必须在 CREATE 之前');
});

/* ------------------------------------------------------------------ */
/* 5. 与触发器保持一致                                                  */
/* ------------------------------------------------------------------ */

test('触发器 fn_touch_streak 也用了 AT TIME ZONE（全局口径统一）', () => {
  /*
   * 如果触发器按 A 口径算日期、汇总函数按 B 口径算，
   * 会出现"续签打卡算到昨天、日报算到今天"的错位。
   *
   * ⚠ 正则别用 /FUNCTION ... [\s\S]*?\$\$/ —— plpgsql 函数体
   * 开头就有 `AS $$`，那样只截到声明部分，取不到函数体里的赋值语句。
   * 正确做法：先按 CREATE FUNCTION 的起点定位，再取一段足够长的窗口。
   */
  const start = CODE.search(/CREATE\s+OR\s+REPLACE\s+FUNCTION\s+fn_touch_streak/i);
  assert.ok(start >= 0, '找不到 fn_touch_streak 定义');

  // 取函数定义之后的一段（足够覆盖 BEGIN...END 主体）
  const window = CODE.slice(start, start + 2000);
  assert.match(window, /AT\s+TIME\s+ZONE/i, 'fn_touch_streak 也应使用 AT TIME ZONE');
});
