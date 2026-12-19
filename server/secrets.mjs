export const MAX_BODY_BYTES = 28_000;

export async function equalSecret(candidate, expected) {
  const digest = value => crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  const [submitted, configured] = await Promise.all([digest(candidate), digest(expected)]);
  const right = new Uint8Array(configured);
  return new Uint8Array(submitted).reduce((diff, byte, index) => diff | (byte ^ right[index]), 0) === 0;
}

export async function readJson(request, maxBytes = MAX_BODY_BYTES) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") ?? "")) {
    return { error: "Ожидается JSON.", status: 415 };
  }
  if (!request.body) return { error: "Пустой запрос.", status: 400 };
  if (Number(request.headers.get("content-length")) > maxBytes) {
    return { error: "Слишком большой запрос.", status: 413 };
  }
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let length = 0;
  let input = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > maxBytes) {
        await reader.cancel();
        return { error: "Слишком большой запрос.", status: 413 };
      }
      input += decoder.decode(value, { stream: true });
    }
    return { data: JSON.parse(input + decoder.decode()) };
  } catch {
    return { error: "Не удалось прочитать JSON.", status: 400 };
  } finally {
    reader.releaseLock();
  }
}

export async function readLimited(response, maximum) {
  if (!response.body) return null;
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maximum) {
        await reader.cancel();
        throw new Error("Response too large");
      }
      chunks.push(value);
    }
    const result = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      result.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return result;
  } finally {
    reader.releaseLock();
  }
}

// Block common secrets in questions, README text and source excerpts before sending.
export function hasSecret(text) {
  if (typeof text !== "string") return false;
  return /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----|\b(?:gh[pousr]_[a-z0-9]{20,}|github_pat_[\w]{24,}|glpat-[\w-]{20,}|xox[baprs]-[\w-]{10,}|hf_[a-z0-9]{20,}|sk-[\w-]{20,}|AKIA[A-Z0-9]{16}|eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{8,})|\bBearer\s+[\w.~-]{16,}|(?:password|passwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret)\b["']?\s*[:=]\s*["']?[^\s"'`$,;{}<>]{8,}|\w+:\/\/[^\s/:@]{1,100}:[^\s/@]{3,}@/i.test(text)
    || /\bAIza[0-9A-Za-z_-]{35}\b|\bBasic\s+(?![A-Z]?[a-z]+(?:\b|$))[A-Za-z0-9+/=]{16,}/.test(text);
}

export function valueHasSecret(value, seen = new Set()) {
  if (typeof value === "string") return hasSecret(value);
  if (!value || typeof value !== "object") return false;
  if (seen.has(value)) return false;
  seen.add(value);
  if (Array.isArray(value)) return value.some(item => valueHasSecret(item, seen));
  for (const [k, v] of Object.entries(value)) {
    if (hasSecret(k) || valueHasSecret(v, seen)) return true;
  }
  return false;
}

export function findSecretSection(question, compact) {
  if (valueHasSecret(question)) return "вопросе";
  if (valueHasSecret(compact.conversation)) return "истории диалога";
  if (valueHasSecret(compact.readme)) return "README";
  if (valueHasSecret(compact.snippets)) return "фрагментах кода";
  for (const [k, v] of Object.entries(compact)) {
    if (k === "conversation" || k === "readme" || k === "snippets") continue;
    if (hasSecret(k) || valueHasSecret(v)) return "данных репозитория";
  }
  return null;
}

// Mask unquoted environment references in code only. Scan the rest as usual.
export function maskEnvReferences(snippets) {
  return snippets.map(file => {
    if (typeof file?.text !== "string") return file;
    const text = file.text.replace(
      /([:=][ \t]*\(?[ \t]*)(?:process\.)?env\.[A-Z_][A-Z0-9_]*(?=[ \t]*(?:[,;}\])]|$|\??\.trim\(\)|(?:\|\||\?\?)[ \t]*(?:""|''|``|null|undefined|false|(?:process\.)?env\.[A-Z_][A-Z0-9_]*)))/gm,
      "$1<env>"
    );
    return { ...file, text };
  });
}

export function serializeSafePayload(payload) {
  try {
    const text = JSON.stringify(payload, (k, v) => {
      if (hasSecret(k) || (typeof v === "string" && hasSecret(v))) throw Error("secret");
      return v;
    });
    return { text };
  } catch (err) {
    return {
      error: err?.message === "secret"
        ? "Данные могут содержать секрет. Запрос к ИИ не отправлен."
        : "Данные имеют неверный формат. Запрос к ИИ не отправлен.",
    };
  }
}
