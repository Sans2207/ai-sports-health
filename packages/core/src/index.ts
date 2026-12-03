// 领域逻辑层：营养 / 训练 / 身体 / 单位 / 格式 / 经期 / 时区
// 纯函数，零运行时依赖，Web 端与移动端共用。
//
// 说明：本项目内部相对导入统一带 `.ts` 后缀，配合 tsconfig 的
// `rewriteRelativeImportExtensions`——既能让 `node --test` 直接跑源码，
// 也能让 tsc 正确产出 `.js`。
export * from './body/index.ts';
export * from './nutrition/index.ts';
export * from './training/index.ts';
export * from './cycle/index.ts';
export * from './units/index.ts';
export * from './format/index.ts';
export * from './geo/index.ts';
export * from './timezone/index.ts';
export * from './domain/index.ts';
// 自适应代谢引擎（能量平衡标定 / 明日预测 / 运动热量多模型 / 实时累计）
export * from './metabolism/index.ts';
