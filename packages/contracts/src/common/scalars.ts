import { z } from 'zod';

export const idSchema = z.string().uuid();
export const isoDateTimeSchema = z.string().datetime({ offset: true });
export const isoDateSchema = z.string().date();
export const nonNegativeIntSchema = z.number().int().nonnegative();
export const positiveIntSchema = z.number().int().positive();
export const decimalIntegerSchema = z
  .string()
  .max(19)
  .regex(/^(0|[1-9]\d*)$/)
  .refine((value) => value.length < 19 || value <= '9223372036854775807', '数值超出 BIGINT 范围');
export const sha256Schema = z.string().regex(/^[0-9a-f]{64}$/);
export const progressSchema = z.number().int().min(0).max(100);
export const labelSchema = z.string().trim().min(1).max(64);
export const queryBooleanSchema = z
  .union([z.boolean(), z.enum(['true', 'false'])])
  .transform((value) => value === true || value === 'true');

/**
 * 外部可提交的数组必须用它，而不是裸的 `z.array(...).max(n)`。
 *
 * Zod 3 解析数组时会对**每个元素**单独校验，并把每个失败元素的 issue 累积起来，
 * **没有提前退出**。裸 `.max(n)` 只是额外记一条 "too_big"，**之后照样逐项校验**——
 * 实测 5 万个失败元素仍然产生 10 万条 issue、约 63 MB 堆增长。
 * 也就是说 `.max()` 限制的是「结果里有多少项」，**限制不了校验开销**。
 *
 * 这里先在预处理阶段判长度，超限时直接返回 `z.NEVER` 并把 issue 标成 `fatal`，
 * 让解析**当场中止**：实测 5 万个元素只产生 1 条 issue、0.1 MB、0.1 ms。
 *
 * `fatal` 不能省：不标 fatal 时 `z.NEVER` 仍会被喂进内层 `z.array()`，
 * 多出一条无意义的 `invalid_type: Expected array, received object`。
 *
 * 下限同样要短路：Zod 3 的 `.min()` 只把状态标成 dirty，**之后照样逐项校验**。
 *
 * 内层保留 `.max(n)` 是为了让 OpenAPI 文档里仍然出现 `maxItems`——
 * `zod-to-json-schema` 会把 `ZodEffects` 摊平成内层 schema 的 JSON Schema。
 *
 * 返回类型显式标注成 `z.ZodType<输出[], ..., 输入[]>`：否则 `z.preprocess` 会把
 * 输入类型抹成 `unknown`，`z.input<typeof schema>` 推导出来的前端入参类型会失真。
 */
export const boundedArray = <T extends z.ZodTypeAny>(element: T, max: number, min?: number) => {
  const inner = min === undefined ? z.array(element).max(max) : z.array(element).min(min).max(max);
  return z.preprocess((value, ctx) => {
    if (Array.isArray(value)) {
      if (value.length > max) {
        ctx.addIssue({
          code: z.ZodIssueCode.too_big,
          maximum: max,
          type: 'array',
          inclusive: true,
          fatal: true,
        });
        return z.NEVER;
      }
      if (min !== undefined && value.length < min) {
        ctx.addIssue({
          code: z.ZodIssueCode.too_small,
          minimum: min,
          type: 'array',
          inclusive: true,
          fatal: true,
        });
        return z.NEVER;
      }
    }
    return value;
  }, inner) as unknown as z.ZodType<z.output<T>[], z.ZodTypeDef, z.input<T>[]>;
};

export type JsonValue =
  null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

/**
 * 递归 JSON 的节点数与深度上限。
 *
 * `jsonValueSchema` 本身没有长度上限，是全系统唯一一处「外部提交的数组长度不可控」
 * 的地方：AI 蓝图导入、厂商 API 工作流、素材溯源参数都走它。实测一次
 * **1 MiB** 的请求体（`{"k": [Infinity, Infinity, ...]}`）能让裸 schema
 * 产生 **34 万条 issue、约 77 MB 堆增长、4.7 秒 CPU**；更糟的是超过
 * 35 万个坏叶子时裸 schema 会**抛 `RangeError: Maximum call stack size exceeded`
 * 把进程直接打崩**——这是典型的校验期放大攻击，`catch` 都接不住。
 *
 * 节点总数比「每个数组的长度」更能约束成本：一个 1 MiB 的请求最多也就
 * 几十万个节点，所以按节点数设限就够，不需要给每一层数组单独配上限。
 */
export const jsonMaxNodes = 20000;
export const jsonMaxDepth = 32;

/**
 * 统计 JSON 的节点数与深度，超限即拒绝。
 *
 * 用 `z.preprocess` 而不是递归 schema 本身来计数：计数发生在**校验之前**，
 * 超限时直接 `z.NEVER` 中止，因此不会产生任何逐元素 issue。
 *
 * 显式栈而不是递归，避免深 JSON 把调用栈打爆——实测裸 `jsonObjectSchema`
 * 遇到 35 万个坏叶子时会抛 `RangeError: Maximum call stack size exceeded`，
 * 直接把进程带走；这里必须能安全地数完再拒绝。
 *
 * ⚠️ **压栈前必须把「已排队的待遍历节点」算进去。**
 * 只看「已访问数 + 当前容器长度」会漏掉栈里已经排队的节点：
 * 实测一个根对象有 19999 个键、其中一个键的值又是个 19998 键的对象时，
 * 辅助栈峰值达到 **39995**——是 `jsonMaxNodes` 的 **2 倍**。
 * 因为栈是后进先出，宽容器先被弹出，它的 19998 个子节点压在
 * 剩下的 19998 个标量之上，两个「各 2 万」叠在一起就成了 4 万。
 *
 * 所以判超限的条件是 **`nodes + stack.length + 当前容器长度`**：
 * 已访问的 + 还在栈里排队的 + 马上要压进去的，才是真正要处理的总量。
 */
function countJsonNodes(value: unknown): { nodes: number; depth: number } {
  let nodes = 0;
  let maxDepth = 0;
  const stack: { value: unknown; depth: number }[] = [{ value, depth: 0 }];
  while (stack.length > 0) {
    const { value: current, depth } = stack.pop()!;
    nodes += 1;
    if (nodes > jsonMaxNodes) return { nodes, depth: maxDepth };
    if (depth > maxDepth) maxDepth = depth;
    if (depth > jsonMaxDepth) return { nodes, depth };
    if (Array.isArray(current)) {
      // nodes 是已访问数，stack.length 是还在排队待遍历的节点数。
      if (nodes + stack.length + current.length > jsonMaxNodes)
        return { nodes: nodes + stack.length + current.length, depth: maxDepth };
      for (const item of current) stack.push({ value: item, depth: depth + 1 });
    } else if (current !== null && typeof current === 'object') {
      const record = current as Record<string, unknown>;
      const keys = Object.keys(record);
      if (nodes + stack.length + keys.length > jsonMaxNodes)
        return { nodes: nodes + stack.length + keys.length, depth: maxDepth };
      for (const key of keys) stack.push({ value: record[key], depth: depth + 1 });
    }
  }
  return { nodes, depth: maxDepth };
}

export const jsonValueSchema: z.ZodType<JsonValue> = z.lazy(() =>
  z.union([
    z.null(),
    z.boolean(),
    z.number().finite(),
    z.string(),
    z.array(jsonValueSchema),
    z.record(jsonValueSchema),
  ]),
);

export const jsonObjectSchema = z.record(jsonValueSchema);

/**
 * 外部可提交的 JSON 对象必须用它（而不是裸的 `jsonObjectSchema`）。
 *
 * 校验前先数节点和深度，超限就 `z.NEVER` 中止——这样放大攻击在**计数阶段**
 * 就被挡掉，不会像裸 schema 那样先产生几十万条 issue 再失败。
 */
export const boundedJsonObjectSchema = z.preprocess((value, ctx) => {
  if (value !== null && typeof value === 'object') {
    const { nodes, depth } = countJsonNodes(value);
    if (nodes > jsonMaxNodes) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `JSON 节点数超过上限 ${jsonMaxNodes}`,
        fatal: true,
      });
      return z.NEVER;
    }
    if (depth > jsonMaxDepth) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `JSON 嵌套深度超过上限 ${jsonMaxDepth}`,
        fatal: true,
      });
      return z.NEVER;
    }
  }
  return value;
}, jsonObjectSchema) as unknown as z.ZodType<
  Record<string, JsonValue>,
  z.ZodTypeDef,
  Record<string, JsonValue>
>;

export const entityDtoFields = {
  id: idSchema,
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
};
export const idParamSchema = z.object({ id: idSchema }).strict();
export const paginationQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce
    .number()
    .int()
    .min(1)
    .transform((size) => Math.min(size, 100))
    .default(20),
  sortOrder: z.enum(['asc', 'desc']).default('desc'),
  keyword: z.string().trim().max(100).optional(),
});
