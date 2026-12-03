/**
 * GET /api/band/ping —— 「这台机器是不是我的手环服务端」探针。
 *
 * ## 用途
 *
 * App 里手环直连要填「服务端地址」。让用户自己回忆/输入 IP 是最大的使用门槛，
 * 所以改成**自动探测**：把这个探针并发打到几个候选地址，谁先回就用谁。
 *
 * ## 为什么不复用 `/api/health/live`
 *
 * 那个路由是**数据接口**，要查库、要跟着业务演进（可能加鉴权、加参数）。
 * 拿它当探针有两个问题：
 *  1. 语义混淆 —— 探活失败会被误读成"心率接口坏了"
 *  2. 它一旦要求登录态，探测就会 401，而这个探针必须在**未登录**时也能用
 *
 * 所以单开一个：零依赖、零查询、恒定极快，并且**这个路由存在本身就说明**
 * "这台服务器是这个项目的服务器"，比任何业务响应都更可靠。
 *
 * ## 约定
 *
 * - 不鉴权：它不返回任何用户数据，只是一句"我在"。
 * - `no-store`：探测结果绝不能被任何一层缓存，否则会误判。
 * - 附带 `service` 标识：将来若同机还跑别的东西，能一眼区分。
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  return Response.json(
    {
      ok: true,
      service: 'ash-band',
      /**
       * 服务端时间。有用处：手机时钟和服务端差太多时，
       * 手环数据的时间戳会整体偏移，这里能一眼看出来。
       */
      serverTime: Date.now(),
    },
    {
      headers: {
        // 探测结果绝不能缓存
        'cache-control': 'no-store, no-cache, must-revalidate',
      },
    },
  );
}