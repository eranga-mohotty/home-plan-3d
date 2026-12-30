import { z } from "zod";
import { NonEmptyStringSchema } from "./project.js";

export const ToolErrorCodeSchema = z.enum([
  "ERR_VALIDATION",
  "ERR_NOT_FOUND",
  "ERR_SCENARIO_READONLY",
  "ERR_MISSING_CALIBRATION",
  "ERR_MISSING_LOCATION",
  "ERR_INVALID_GEOMETRY",
  "ERR_COLLISION",
  "ERR_CUT_EXCEEDS_STOCK",
]);
export type ToolErrorCode = z.infer<typeof ToolErrorCodeSchema>;

export const ToolErrorSchema = z.object({
  code: ToolErrorCodeSchema,
  message: NonEmptyStringSchema,
  field: NonEmptyStringSchema.optional(),
});
export type ToolError = z.infer<typeof ToolErrorSchema>;

export interface ToolResult<T = unknown> {
  ok: boolean;
  toolName: string;
  data?: T;
  units?: Record<string, string>;
  warnings: string[];
  errors: ToolError[];
}

export function createToolResultSchema<T extends z.ZodTypeAny>(dataSchema: T) {
  return z
    .object({
      ok: z.boolean(),
      toolName: NonEmptyStringSchema,
      data: dataSchema.optional(),
      units: z.record(z.string(), z.string()).optional(),
      warnings: z.array(z.string()),
      errors: z.array(ToolErrorSchema),
    })
    .superRefine((result, ctx) => {
      if (!result.ok && result.errors.length === 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["errors"],
          message: "errors must be non-empty when ok is false",
        });
      }
    });
}

export const ToolResultSchema = createToolResultSchema(z.unknown());

export const ToolDefinitionSchema = z.object({
  name: NonEmptyStringSchema,
  description: NonEmptyStringSchema,
  parameters: z.record(z.string(), z.unknown()),
});
export type ToolDefinition = z.infer<typeof ToolDefinitionSchema>;

export const AssistantMessageRoleSchema = z.enum([
  "system",
  "user",
  "assistant",
  "tool",
]);
export type AssistantMessageRole = z.infer<typeof AssistantMessageRoleSchema>;

export const AssistantMessageSchema = z.object({
  role: AssistantMessageRoleSchema,
  content: z.string(),
  toolCallId: NonEmptyStringSchema.optional(),
  toolName: NonEmptyStringSchema.optional(),
});
export type AssistantMessage = z.infer<typeof AssistantMessageSchema>;

export const AssistantToolCallSchema = z.object({
  id: NonEmptyStringSchema,
  name: NonEmptyStringSchema,
  arguments: z.record(z.string(), z.unknown()),
});
export type AssistantToolCall = z.infer<typeof AssistantToolCallSchema>;

export const AssistantTurnResponseSchema = z.object({
  text: z.string(),
  toolCalls: z.array(AssistantToolCallSchema),
});
export type AssistantTurnResponse = z.infer<typeof AssistantTurnResponseSchema>;

export const ToolCallLogEntrySchema = z.object({
  id: NonEmptyStringSchema,
  toolName: NonEmptyStringSchema,
  arguments: z.record(z.string(), z.unknown()),
  result: ToolResultSchema,
  timestamp: z.string().datetime(),
});
export type ToolCallLogEntry = z.infer<typeof ToolCallLogEntrySchema>;
