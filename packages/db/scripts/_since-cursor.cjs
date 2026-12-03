/**
 * 取增量游标：gb_huami 已入库的最大 ts，往前推 1 小时。
 * 用独立文件而不是内联 -e，是为了避免 PowerShell 的引号嵌套地狱。
 *
 * 输出：ISO 时间字符串；没有数据则输出空行。
 */
const { Client } = require('pg');

const url = process.env.DATABASE_URL.replace(/[?&]schema=[^&]*/, '');

(async () => {
  const c = new Client({ connectionString: url });
  await c.connect();
  const r = await c.query("select max(ts) mx from health_sample where source = 'gb_huami'");
  await c.end();

  const mx = r.rows[0] && r.rows[0].mx;
  if (!mx) {
    console.log('');
    return;
  }
  // 往前留 1 小时重叠：兜住「手环补传历史数据」，重复部分由幂等去重
  const d = new Date(mx);
  d.setHours(d.getHours() - 1);
  console.log(d.toISOString());
})().catch((e) => {
  console.error('CURSOR_ERR ' + e.message);
  process.exit(1);
});
