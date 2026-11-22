import "server-only";
import OpenAI from "openai";
import type { z } from "zod";

/**
 * The one place that talks to a language model. Every supported provider speaks the
 * OpenAI chat completions API, so switching is just a base URL:
 *
 * - ollama (default when OPENAI_API_KEY is unset): a local model served by Ollama
 * - openai: OpenAI's API (OPENAI_API_KEY)
 * - openai-compatible: anything else with that API, e.g. LM Studio or llama.cpp (LLM_BASE_URL)
 */

type Provider = "ollama" | "openai" | "openai-compatible";

interface LlmConfig {
  provider: Provider;
  baseURL?: string;
  apiKey: string;
  model: string;
}

function config(): LlmConfig {
  const provider = (process.env.LLM_PROVIDER?.trim().toLowerCase() ||
    (process.env.OPENAI_API_KEY ? "openai" : "ollama")) as Provider;

  switch (provider) {
    case "openai":
      if (!process.env.OPENAI_API_KEY) throw new Error("LLM_PROVIDER is openai but OPENAI_API_KEY is not set.");
      return {
        provider,
        apiKey: process.env.OPENAI_API_KEY,
        model: process.env.LLM_MODEL || process.env.OPENAI_MODEL || "gpt-5.4-mini",
      };
    case "ollama":
      return {
        provider,
        baseURL: process.env.LLM_BASE_URL || "http://localhost:11434/v1",
        apiKey: "ollama",
        model: process.env.LLM_MODEL || "gemma3:12b",
      };
    case "openai-compatible":
      if (!process.env.LLM_BASE_URL) throw new Error("LLM_PROVIDER is openai-compatible but LLM_BASE_URL is not set.");
      return {
        provider,
        baseURL: process.env.LLM_BASE_URL,
        apiKey: process.env.LLM_API_KEY || "not-needed",
        model: process.env.LLM_MODEL || "local-model",
      };
    default:
      throw new Error(`Unknown LLM_PROVIDER "${provider}". Use ollama, openai, or openai-compatible.`);
  }
}

let cached: { key: string; client: OpenAI } | null = null;

function client(cfg: LlmConfig): OpenAI {
  const key = `${cfg.baseURL}|${cfg.apiKey}`;
  if (cached?.key !== key) {
    cached = {
      key,
      // Local models can be slow, especially on the first call while the model loads.
      client: new OpenAI({ baseURL: cfg.baseURL, apiKey: cfg.apiKey, timeout: 180_000, maxRetries: 1 }),
    };
  }
  return cached.client;
}

/** "provider/model", stored on each lead so you can compare results across models. */
export function modelName(): string {
  const cfg = config();
  return `${cfg.provider}/${cfg.model}`;
}

/** Removes reasoning blocks that some local models (Qwen, DeepSeek) put in their output. */
function stripThinking(text: string): string {
  return text.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
}

async function complete(
  system: string,
  user: string,
  responseFormat?: OpenAI.ChatCompletionCreateParams["response_format"],
  deterministic = false,
): Promise<string> {
  const cfg = config();
  // Classification should give the same answer for the same post every time; local models sample
  // randomly by default, which made borderline posts flip between runs. (OpenAI's reasoning models
  // reject these parameters, so only for Ollama / OpenAI-compatible servers.)
  const sampling = deterministic && cfg.provider !== "openai" ? { temperature: 0, seed: 42 } : {};
  // Qwen3 "thinks" at length before answering by default, which made each post take minutes.
  // reasoning_effort "none" turns that off on Ollama (its /no_think prompt switch is ignored through
  // the OpenAI-compatible API); LLM_THINKING=on keeps it.
  const noThink = cfg.provider !== "openai" && /qwen3/i.test(cfg.model) && process.env.LLM_THINKING !== "on";
  try {
    const completion = await client(cfg).chat.completions.create({
      model: cfg.model,
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
      ...(responseFormat ? { response_format: responseFormat } : {}),
      ...sampling,
      ...(noThink ? ({ reasoning_effort: "none" } as unknown as Record<string, never>) : {}),
    });
    return stripThinking(completion.choices[0]?.message?.content ?? "");
  } catch (err) {
    if (cfg.provider === "ollama" && err instanceof OpenAI.APIConnectionError) {
      throw new Error(`Can't reach Ollama at ${cfg.baseURL}. Is it running? (ollama serve)`);
    }
    if (cfg.provider === "ollama" && err instanceof OpenAI.NotFoundError) {
      throw new Error(`Ollama doesn't have the model "${cfg.model}". Run: ollama pull ${cfg.model}`);
    }
    throw err;
  }
}

export async function generateText(system: string, user: string): Promise<string> {
  const text = await complete(system, user);
  if (!text) throw new Error("The AI returned an empty response.");
  return text;
}

/** Pulls the first JSON object out of a reply, for models that wrap it in prose or code fences. */
function extractJson(text: string): unknown {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end <= start) throw new Error("No JSON object in the AI's reply.");
  return JSON.parse(text.slice(start, end + 1));
}

/**
 * Asks for JSON matching `jsonSchema` and validates it with `validator`. Uses structured
 * outputs where supported; if the reply still doesn't validate (common with small local
 * models), retries once with the schema spelled out in the prompt.
 */
export async function generateJson<T>(
  system: string,
  user: string,
  name: string,
  jsonSchema: Record<string, unknown>,
  validator: z.ZodType<T>,
): Promise<T> {
  let lastError: unknown;
  const attempts: [string, OpenAI.ChatCompletionCreateParams["response_format"]][] = [
    [system, { type: "json_schema", json_schema: { name, strict: true, schema: jsonSchema } }],
    [
      `${system}\n\nRespond with only a JSON object matching this JSON schema, with every property present:\n${JSON.stringify(jsonSchema)}`,
      { type: "json_object" },
    ],
  ];
  for (const [prompt, format] of attempts) {
    try {
      return validator.parse(extractJson(await complete(prompt, user, format, true)));
    } catch (err) {
      if (err instanceof Error && /Can't reach|doesn't have the model|API_KEY/.test(err.message)) throw err;
      lastError = err;
    }
  }
  throw new Error(`The AI's analysis was malformed: ${lastError instanceof Error ? lastError.message : lastError}`);
}
