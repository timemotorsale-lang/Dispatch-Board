import fs from "node:fs/promises";
import path from "node:path";

// Prisma formats its generated schema; compare tokens rather than file bytes.
// Keep string literals intact (including whitespace and comment-like content).
function schemaTokens(schema) {
  const tokens = (schema.match(/"(?:\\[\s\S]|[^"\\])*"|\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|[\p{L}\p{N}_]+|[^\s]/gu) ?? [])
    .filter(token => !token.startsWith("//") && !token.startsWith("/*"));
  // Prisma's formatter also groups model-level attributes (e.g. @@unique
  // before @@index). Sort only consecutive model-level attributes, keeping
  // all field order and the tokens inside each attribute intact.
  const result = [];
  let depth = 0;
  for (let i = 0; i < tokens.length;) {
    if (depth === 1 && tokens[i] === "@" && tokens[i + 1] === "@") {
      const attributes = [];
      while (tokens[i] === "@" && tokens[i + 1] === "@") {
        const start = i;
        i += 3; // @@ and attribute name
        if (tokens[i] === "(") {
          let parens = 0;
          do {
            if (tokens[i] === "(") parens++;
            if (tokens[i] === ")") parens--;
            i++;
          } while (i < tokens.length && parens > 0);
        }
        attributes.push(tokens.slice(start, i));
      }
      attributes.sort((a, b) => {
        const left = JSON.stringify(a), right = JSON.stringify(b);
        return left < right ? -1 : left > right ? 1 : 0;
      });
      result.push(...attributes.flat());
    } else {
      if (tokens[i] === "{") depth++;
      if (tokens[i] === "}") depth--;
      result.push(tokens[i++]);
    }
  }
  return result;
}

export function schemasMatch(source, generated) {
  const left = schemaTokens(source);
  const right = schemaTokens(generated);
  return left.length > 0 && left.length === right.length && left.every((token, index) => token === right[index]);
}

export async function generatedSchemaMatches(root, clientDir) {
  try {
    const [source, generated] = await Promise.all([
      fs.readFile(path.join(root, "prisma", "schema.prisma"), "utf8"),
      fs.readFile(path.join(clientDir, "schema.prisma"), "utf8")
    ]);
    return schemasMatch(source, generated);
  } catch {
    return false;
  }
}
