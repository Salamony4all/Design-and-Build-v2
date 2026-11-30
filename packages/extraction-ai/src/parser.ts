// packages/extraction-ai/src/parser.ts
// VERBATIM PRESERVATION of parseAIResponse from
// apps/editor/src/lib/orchestration/gemini-pipeline.ts (freeze sha256 c588b796…).
// §5: exact sanitization chain — control-char strip → bullet strip → brace
// extraction → key-quoting repair → balanced-block scan → JSON.parse →
// trailing-comma repair → Function-eval fallback → Zod validation.
// Do NOT replace with a generic implementation (parity requirement).

import { StructuralSchema, type StructuralSchemaType } from './schema';

/**
 * Nulls the model writes for fields it has no value for (e.g. `"name": null`) dropped, so
 * the schema's optional fields take them as absent. Added after the preserved chain above:
 * the shell pass failed on a real plan with "Expected string, received null".
 */
export function withoutNulls(value: unknown): unknown {
  if (Array.isArray(value)) return value.filter((v) => v !== null).map(withoutNulls);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) if (v !== null) out[k] = withoutNulls(v);
    return out;
  }
  return value;
}

/**
 * An answer cut off part-way (at the length or time limit), closed so it parses: everything up to
 * the last object completed inside a list (a wall, a door, a piece of furniture) or the last
 * top-level field completed, with the lists and objects still open closed after it. A piece cut
 * in the middle is dropped rather than kept half-written. Null when the text is not a cut-off
 * JSON object (it closes, or nothing complete was written). Added after the preserved chain
 * above, for Claude's long answers.
 */
export function closeTruncatedJson(text: string): string | null {
  const start = text.indexOf('{');
  if (start < 0) return null;
  const closers: string[] = [];
  let inString = false;
  let escaped = false;
  let cutAt = -1;
  let cutClosers: string[] = [];
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') closers.push('}');
    else if (ch === '[') closers.push(']');
    else if (ch === '}' || ch === ']') {
      closers.pop();
      if (closers.length === 0) return null; // the answer closes: not cut off
      // An object completed inside a list, or a complete top-level field (never a point of a
      // boundary: a half-written outline is not kept).
      if ((ch === '}' && closers[closers.length - 1] === ']') || closers.length === 1) {
        cutAt = i + 1;
        cutClosers = closers.slice();
      }
    }
  }
  if (cutAt < 0) return null;
  return text.slice(start, cutAt) + cutClosers.reverse().join('');
}

export function parseAIResponse(text: string): StructuralSchemaType {
  // Clean control characters
  let cleanedText = text.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, "");
  cleanedText = cleanedText.replace(/^\s*\*\s*/gm, "");

  const firstBrace = cleanedText.indexOf('{');
  const lastBrace = cleanedText.lastIndexOf('}');

  if (firstBrace === -1 || lastBrace === -1) {
    throw new Error("No JSON structure found in AI response. The model may have returned only text.");
  }

  const potentialJson = cleanedText.substring(firstBrace, lastBrace + 1);

  let sanitizedJson = potentialJson
    .replace(/^\s*\*\s*/gm, "")
    .replace(/^[ \t]*[-+•]\s*/gm, "")
    .replace(/\\n/g, " ")
    .trim();

  // Ensure keys are double-quoted if they aren't
  sanitizedJson = sanitizedJson.replace(/^(\s*)(\w+):(\s*\{)/gm, '$1"$2":$3');
  sanitizedJson = sanitizedJson.replace(/^(\s*)(\w+):(\s*\[)/gm, '$1"$2":$3');

  const blocks: string[] = [];
  let startIdx = -1;
  let braceCount = 0;

  for (let i = 0; i < sanitizedJson.length; i++) {
    if (sanitizedJson[i] === '{') {
      if (braceCount === 0) startIdx = i;
      braceCount++;
    } else if (sanitizedJson[i] === '}') {
      braceCount--;
      if (braceCount === 0 && startIdx !== -1) {
        blocks.push(sanitizedJson.substring(startIdx, i + 1));
        startIdx = -1;
      }
    }
  }

  if (blocks.length === 0) throw new Error("No JSON objects found in AI response.");

  const sortedBlocks = blocks.sort((a, b) => b.length - a.length);

  let parsedData: any = null;
  for (const block of sortedBlocks) {
    try {
      parsedData = JSON.parse(block);
      break;
    } catch {
      try {
        const sanitized = block.replace(/,\s*([\]}])/g, '$1');
        parsedData = JSON.parse(sanitized);
        break;
      } catch {
        try {
          parsedData = new Function(`return (${block})`)();
          break;
        } catch {
          continue;
        }
      }
    }
  }

  if (!parsedData) throw new Error("AI returned multiple objects, but none were valid JSON structure.");

  try {
    return StructuralSchema.parse(withoutNulls(parsedData));
  } catch (zodError: any) {
    console.error("Zod Validation Error:", zodError);
    throw new Error("AI returned data that did not match the expected structural schema. " + zodError.errors.map((e: any) => e.message).join(", "));
  }
}
