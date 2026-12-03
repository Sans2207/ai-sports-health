/**
 * zod → JSON Schema（OpenAI / DeepSeek / 通义等 OpenAI 兼容协议的工具入参格式）
 *
 * 为什么自己写：zod v3 没有内置 toJSONSchema，而多引一个 zod-to-json-schema
 * 只为覆盖本项目用到的少数几种 schema 形态不划算。
 * 这里覆盖本项目 24 个工具实际用到的子集，遇到不支持的类型会抛错（fail fast，
 * 避免模型拿到一份错误的 schema 后静默跑偏）。
 */

import { z } from 'zod';

export interface JsonSchema {
  type?: string;
  description?: string;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  enum?: string[];
  default?: unknown;
  anyOf?: JsonSchema[];
  oneOf?: JsonSchema[];
  pattern?: string;
  minimum?: number;
  maximum?: number;
  additionalProperties?: boolean;
}

/** 把 zod schema 转成 OpenAI function calling 用的 JSON Schema */
export function zodToJsonSchema(schema: z.ZodTypeAny): JsonSchema {
  const def = schema._def as { typeName?: string; description?: string };

  // 处理 .describe() / .default() / .optional() 包裹
  if (def.typeName === 'ZodOptional') {
    return zodToJsonSchema((schema as z.ZodOptional<z.ZodTypeAny>).unwrap());
  }
  if (def.typeName === 'ZodDefault') {
    const inner = zodToJsonSchema((schema as z.ZodDefault<z.ZodTypeAny>).removeDefault());
    return { ...inner, default: (schema as z.ZodDefault<z.ZodTypeAny>)._def.defaultValue() };
  }
  if (def.typeName === 'ZodEffects') {
    // .refine() 之类不改变结构，直接取内部类型
    return zodToJsonSchema((schema as unknown as { _def: { schema: z.ZodTypeAny } })._def.schema);
  }

  const result: JsonSchema = {};

  switch (def.typeName) {
    case 'ZodString': {
      result.type = 'string';
      const checks = (schema as z.ZodString)._def.checks ?? [];
      for (const check of checks) {
        if (check.kind === 'regex') {
          const patternCheck = check as unknown as { regex: RegExp };
          result.pattern = patternCheck.regex.source;
        }
      }
      break;
    }
    case 'ZodNumber': {
      result.type = 'number';
      const checks = (schema as z.ZodNumber)._def.checks ?? [];
      for (const check of checks) {
        if (check.kind === 'min') result.minimum = (check as unknown as { value: number }).value;
        if (check.kind === 'max') result.maximum = (check as unknown as { value: number }).value;
        if (check.kind === 'int') result.type = 'integer';
      }
      break;
    }
    case 'ZodBoolean':
      result.type = 'boolean';
      break;
    case 'ZodEnum': {
      result.type = 'string';
      result.enum = [...(schema as z.ZodEnum<[string, ...string[]]>)._def.values];
      break;
    }
    case 'ZodNativeEnum':
      result.type = 'string';
      break;
    case 'ZodArray': {
      result.type = 'array';
      result.items = zodToJsonSchema((schema as z.ZodArray<z.ZodTypeAny>)._def.type);
      break;
    }
    case 'ZodObject': {
      const shape = (schema as z.ZodObject<z.ZodRawShape>).shape;
      result.type = 'object';
      result.properties = {};
      result.required = [];

      for (const [key, value] of Object.entries(shape)) {
        result.properties[key] = zodToJsonSchema(value as z.ZodTypeAny);
        const valueTypeName = (value as z.ZodTypeAny)._def.typeName;
        if (valueTypeName !== 'ZodOptional' && valueTypeName !== 'ZodDefault') {
          result.required.push(key);
        }
      }
      if (result.required.length === 0) delete result.required;
      result.additionalProperties = false;
      break;
    }
    case 'ZodRecord': {
      result.type = 'object';
      result.additionalProperties = true;
      break;
    }
    case 'ZodUnion': {
      const options = (schema as z.ZodUnion<[z.ZodTypeAny, ...z.ZodTypeAny[]]>)._def.options;
      result.anyOf = options.map((option) => zodToJsonSchema(option));
      break;
    }
    case 'ZodLiteral': {
      const value = (schema as z.ZodLiteral<unknown>)._def.value;
      result.enum = [String(value)];
      result.type = typeof value === 'number' ? 'number' : typeof value === 'boolean' ? 'boolean' : 'string';
      break;
    }
    case 'ZodAny':
    case 'ZodUnknown':
      // 不约束类型：OpenAI 允许省略 type
      break;
    case 'ZodNull':
      result.type = 'null';
      break;
    default:
      throw new Error(`zodToJsonSchema 暂不支持的类型：${def.typeName}`);
  }

  if (def.description) result.description = def.description;
  return result;
}
