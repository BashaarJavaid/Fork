// The `emit_extraction` tool: its input schema is the rule language in DESIGN.md §4.
// The schema guides the model; `validateExtraction` in src/core is what actually decides.
// T-11: `additionalProperties: false` on every object and "a JSON object/list, not a string" in the descriptions, aimed at
// T-01's first-try failures (nested fields sent as strings, fields hoisted to the top level). Untested until phase 2.
// Tool shape: https://developer.atlassian.com/platform/forge/runtime-reference/forge-llms-api-reference/
import type { ToolSchema } from "@forge/llm";

const cond = {
  type: "object",
  additionalProperties: false,
  description:
    'Exactly one of: {"all":[cond,...]}, {"any":[cond,...]}, {"not":cond}, or a comparison {"input":name,"op":op,"value":v}. ' +
    "lt/le/gt/ge only on int inputs; eq/ne on every kind. The value has the input's type (an enum value, true/false, or an integer). Nest at most 4 deep.",
  properties: {
    all: { type: "array", items: { $ref: "#/$defs/cond" } },
    any: { type: "array", items: { $ref: "#/$defs/cond" } },
    not: { $ref: "#/$defs/cond" },
    input: { type: "string" },
    op: { type: "string", enum: ["eq", "ne", "lt", "le", "gt", "ge"] },
    value: { type: ["string", "integer", "boolean"] },
  },
};

export const EMIT_EXTRACTION_TOOL: ToolSchema = {
  type: "function",
  function: {
    name: "emit_extraction",
    description:
      "Return the analysis of the requirement: either supported=false with a reason, or one shared vocabulary and 2 to 6 interpretations written as rules over it.",
    parameters: {
      type: "object",
      additionalProperties: false,
      $defs: { cond },
      required: ["supported"],
      properties: {
        supported: { type: "boolean", description: "false when the text has no rule that decides an outcome from conditions." },
        reason: { type: "string", description: "Only when supported is false: why, in one or two plain sentences." },
        vocabulary: {
          type: "object",
          additionalProperties: false,
          description: "Only when supported is true. A JSON object, not a string. Shared by every interpretation.",
          required: ["inputs", "outcomes"],
          properties: {
            inputs: {
              type: "array",
              minItems: 1,
              maxItems: 6,
              items: {
                type: "object",
                additionalProperties: false,
                required: ["name", "label", "kind"],
                properties: {
                  name: { type: "string", description: "snake_case identifier, unique" },
                  label: { type: "string", description: "Short plain-words label, e.g. 'Days since purchase'" },
                  kind: { type: "string", enum: ["enum", "bool", "int"] },
                  values: { type: "array", items: { type: "string" }, minItems: 2, maxItems: 6, description: "enum only: 2 to 6 distinct values" },
                  min: { type: "integer", description: "int only" },
                  max: { type: "integer", description: "int only, greater than min" },
                  boundaries: {
                    type: "array",
                    items: { type: "integer" },
                    minItems: 1,
                    maxItems: 3,
                    description: "int only: 1 to 3 integers inside [min, max] where the requirement's stated limits sit",
                  },
                },
              },
            },
            outcomes: { type: "array", items: { type: "string" }, minItems: 2, maxItems: 4 },
          },
        },
        interpretations: {
          type: "array",
          minItems: 2,
          maxItems: 6,
          description: "Only when supported is true. A JSON list of objects, not a string.",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["id", "title", "summary", "rules", "otherwise", "basis"],
            properties: {
              id: { type: "string", description: '"A", "B", "C", ...' },
              title: { type: "string", maxLength: 59, description: "Under 60 characters; names what makes this reading different" },
              summary: { type: "string", description: "One or two sentences in plain words" },
              rules: {
                type: "array",
                minItems: 1,
                maxItems: 12,
                description: "Tried in order; the first rule whose condition holds decides the outcome.",
                items: {
                  type: "object",
                  additionalProperties: false,
                  required: ["when", "then"],
                  properties: { when: { $ref: "#/$defs/cond" }, then: { type: "string", description: "One of the outcomes" } },
                },
              },
              otherwise: { type: "string", description: "Outcome when no rule matches; one of the outcomes" },
              basis: {
                type: "array",
                minItems: 1,
                items: {
                  type: "object",
                  additionalProperties: false,
                  required: ["kind"],
                  properties: {
                    kind: { type: "string", enum: ["issue", "linked-issue", "assumption"] },
                    key: { type: "string", description: "kind=linked-issue: the linked issue's key" },
                    quote: { type: "string", description: "kind=issue or linked-issue: words copied exactly from that text" },
                    text: { type: "string", description: "kind=assumption: the assumption in plain words" },
                  },
                },
              },
            },
          },
        },
      },
    },
  },
};
