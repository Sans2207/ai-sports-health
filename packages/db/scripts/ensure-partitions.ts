/**
 * 提前创建 health_sample 的月度分区。
 *
 * 建议挂到定时任务（每周一次），避免跨月时写入落到"没有匹配分区"的报错。
 * 例如 crontab: 0 4 * * 1  node scripts/ensure-partitions.ts
 */

import { createPgClient } from './_lib.ts';

async function main(): Promise<void> {
  const monthsAhead = Number(process.argv[2] ?? 3);

  const client = createPgClient();
  await client.connect();

  try {
    const res = await client.query<{ fn_ensure_health_partitions: number }>(
      'SELECT fn_ensure_health_partitions($1)',
      [monthsAhead],
    );

    const created = res.rows[0]?.fn_ensure_health_partitions ?? 0;
    console.log(`health_sample 分区：新建 ${created} 个（提前 ${monthsAhead} 个月）`);

    const list = await client.query<{ relname: string }>(
      `SELECT c.relname
         FROM pg_class c
         JOIN pg_inherits i ON i.inhrelid = c.oid
         JOIN pg_class p ON p.oid = i.inhparent
        WHERE p.relname = 'health_sample'
        ORDER BY c.relname`,
    );
    console.log(`当前分区共 ${list.rowCount} 个：${list.rows.map((r) => r.relname).join(', ')}`);
  } catch (err) {
    console.error('创建分区失败（health_sample 可能还是普通表，见 sql/002）：', err instanceof Error ? err.message : err);
    process.exit(1);
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
