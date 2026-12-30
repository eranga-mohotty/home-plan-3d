import {
  AssistantMessageRoleSchema,
  NonEmptyStringSchema,
  type AssistantMessageRole,
} from "@hometwin/shared-schemas";
import type { FastifyPluginAsync } from "fastify";
import type { Kysely } from "kysely";
import {
  AssistantService,
  AssistantServiceError,
  type AssistantProviderChoice,
} from "../application/AssistantService.js";
import type { IAssistantProvider } from "../infrastructure/ai/index.js";
import type { HomeTwinDatabase } from "../infrastructure/db/index.js";
import {
  ProjectIdParamsSchema,
  formatIssues,
  handleRouteError,
  sendError,
  type ValidationIssueSummary,
} from "./project-route-helpers.js";

export interface AssistantRoutesOptions {
  db: Kysely<HomeTwinDatabase>;
  assistantProvider?: IAssistantProvider;
}

const ALLOWED_BODY_KEYS = new Set(["message", "history", "allowRemoteAi", "provider"]);
const ALLOWED_HISTORY_KEYS = new Set(["role", "content"]);
const PROVIDER_CHOICES = new Set<string>([
  "fake",
  "openai_compatible",
  "gemini",
  "anthropic",
]);

interface ParsedAssistantChatBody {
  message: string;
  history?: Array<{ role: AssistantMessageRole; content: string }>;
  allowRemoteAi?: boolean;
  provider?: AssistantProviderChoice;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseAssistantChatBody(
  raw: unknown,
):
  | { ok: true; data: ParsedAssistantChatBody }
  | { ok: false; message: string; details?: ValidationIssueSummary[] } {
  if (!isPlainObject(raw)) {
    return { ok: false, message: "Request body must be a JSON object" };
  }

  for (const key of Object.keys(raw)) {
    if (!ALLOWED_BODY_KEYS.has(key)) {
      return {
        ok: false,
        message: `Unexpected field "${key}"`,
        details: [{ path: key, code: "unrecognized_keys", message: `Unexpected field "${key}"` }],
      };
    }
  }

  const messageParsed = NonEmptyStringSchema.safeParse(raw.message);
  if (!messageParsed.success) {
    return {
      ok: false,
      message: "Invalid message",
      details: formatIssues(
        messageParsed.error.issues.map((issue) => ({
          ...issue,
          path: ["message", ...issue.path],
        })),
      ),
    };
  }

  let history: Array<{ role: AssistantMessageRole; content: string }> | undefined;
  if (raw.history !== undefined) {
    if (!Array.isArray(raw.history)) {
      return {
        ok: false,
        message: "history must be an array",
        details: [{ path: "history", code: "invalid_type", message: "Expected array" }],
      };
    }
    history = [];
    for (let i = 0; i < raw.history.length; i += 1) {
      const item: unknown = raw.history[i];
      if (!isPlainObject(item)) {
        return {
          ok: false,
          message: `history[${i}] must be an object`,
          details: [
            { path: `history.${i}`, code: "invalid_type", message: "Expected object" },
          ],
        };
      }
      for (const key of Object.keys(item)) {
        if (!ALLOWED_HISTORY_KEYS.has(key)) {
          return {
            ok: false,
            message: `Unexpected field "history[${i}].${key}"`,
            details: [
              {
                path: `history.${i}.${key}`,
                code: "unrecognized_keys",
                message: `Unexpected field "${key}"`,
              },
            ],
          };
        }
      }
      const roleParsed = AssistantMessageRoleSchema.safeParse(item.role);
      if (!roleParsed.success) {
        return {
          ok: false,
          message: `history[${i}].role is invalid`,
          details: [
            {
              path: `history.${i}.role`,
              code: "invalid_enum_value",
              message: "Role must be user, assistant, system, or tool",
            },
          ],
        };
      }
      if (typeof item.content !== "string") {
        return {
          ok: false,
          message: `history[${i}].content must be a string`,
          details: [
            { path: `history.${i}.content`, code: "invalid_type", message: "Expected string" },
          ],
        };
      }
      history.push({ role: roleParsed.data, content: item.content });
    }
  }

  if (raw.allowRemoteAi !== undefined && typeof raw.allowRemoteAi !== "boolean") {
    return {
      ok: false,
      message: "allowRemoteAi must be a boolean",
      details: [{ path: "allowRemoteAi", code: "invalid_type", message: "Expected boolean" }],
    };
  }

  let provider: AssistantProviderChoice | undefined;
  if (raw.provider !== undefined) {
    if (typeof raw.provider !== "string" || !PROVIDER_CHOICES.has(raw.provider)) {
      return {
        ok: false,
        message: "provider must be fake, openai_compatible, gemini, or anthropic",
        details: [
          {
            path: "provider",
            code: "invalid_enum_value",
            message: "Unsupported provider",
          },
        ],
      };
    }
    provider = raw.provider as AssistantProviderChoice;
  }

  return {
    ok: true,
    data: {
      message: messageParsed.data,
      ...(history !== undefined ? { history } : {}),
      ...(raw.allowRemoteAi !== undefined ? { allowRemoteAi: raw.allowRemoteAi } : {}),
      ...(provider !== undefined ? { provider } : {}),
    },
  };
}

export const assistantRoutes: FastifyPluginAsync<AssistantRoutesOptions> = async (
  server,
  options,
) => {
  const service = new AssistantService(
    options.db,
    options.assistantProvider !== undefined
      ? { assistantProvider: options.assistantProvider }
      : {},
  );

  server.setErrorHandler((error, request, reply) => {
    if (error instanceof AssistantServiceError) {
      return sendError(reply, error.statusCode, error.code, error.message);
    }
    return handleRouteError(error, request, reply);
  });

  server.post("/api/projects/:id/assistant/chat", async (request, reply) => {
    const params = ProjectIdParamsSchema.safeParse(request.params);
    if (!params.success) {
      return sendError(
        reply,
        400,
        "ERR_VALIDATION",
        "Invalid project id",
        formatIssues(params.error.issues),
      );
    }

    const parsedBody = parseAssistantChatBody(request.body);
    if (!parsedBody.ok) {
      return sendError(
        reply,
        400,
        "ERR_VALIDATION",
        parsedBody.message,
        parsedBody.details,
      );
    }

    return service.chat({
      projectId: params.data.id,
      ...parsedBody.data,
    });
  });
};
