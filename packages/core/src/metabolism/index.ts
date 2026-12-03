/**
 * 自适应代谢引擎（AME · Adaptive Metabolic Engine）
 *
 * 一句话：**不靠公式猜，从你的真实数据里算出你的代谢。**
 *
 * 三层结构：
 *
 * | 层 | 文件 | 干什么 |
 * | --- | --- | --- |
 * | 标定层 | `energy-balance.ts` | 用「摄入 + 体重趋势」反推实测总消耗，再借步数剥离出 BMR |
 * | 预测层 | `adaptive-bmr.ts` | 按体重趋势与代谢适应外推明日 BMR / 总消耗 |
 * | 运动层 | `exercise-energy.ts` | 心率 / 容量 / MET 多模型融合，带个人系数自学习 |
 *
 * 支撑模块：
 *  - `met-table.ts`     运动类型 → MET 代谢当量（含 ACSM 速度修正）
 *  - `strength-level.ts` 相对力量分档（无体脂率时推断瘦体重）
 *  - `live.ts`           实时心率流的分段积分（设备桥用）
 *  - `snapshot.ts`       把以上全部组装成「每天一次」的完整结论
 *
 * 全部纯函数、零运行时依赖，Web 端与设备桥共用同一套口径。
 */

export * from './constants.ts';
export * from './met-table.ts';
export * from './energy-balance.ts';
export * from './adaptive-bmr.ts';
export * from './exercise-energy.ts';
export * from './strength-level.ts';
export * from './live.ts';
export * from './snapshot.ts';
