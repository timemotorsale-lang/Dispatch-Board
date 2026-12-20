import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, writeFile, rm, rmdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { generatedSchemaMatches, schemasMatch } from "./prisma-schema-freshness.mjs";

const base = 'model Account {\n id String @id\n label String @default("a // b")\n}';

test("schema comparison ignores formatting and comments but preserves literals", () => {
  assert.equal(schemasMatch(base, '// generated\r\nmodel Account {\r\n id   String @id\r\n label String @default( "a // b" )\r\n}'), true);
  assert.equal(schemasMatch(base, base.replace('a // b', 'a//b')), false);
  assert.equal(schemasMatch(base, base.replace('a // b', 'a /* b */')), false);
});

test("schema comparison rejects missing models, changed field types and empty schemas", () => {
  assert.equal(schemasMatch(`${base}\nmodel CollectionContractOpening { id String @id }`, base), false);
  assert.equal(schemasMatch(base, base.replace('label String', 'label Int')), false);
  assert.equal(schemasMatch(base, base.replace('@id', '@unique')), false);
  assert.equal(schemasMatch('', ''), false);
});

test("formatter reordering model attributes does not hide a changed composite index", () => {
  const source = 'model Account { id String @id label String @@index([label, id]) @@unique([label], map: "unique(label)") }';
  const formatted = 'model Account { id String @id label String @@unique([label], map: "unique(label)") @@index([label, id]) }';
  assert.equal(schemasMatch(source, formatted), true);
  assert.equal(schemasMatch(source, formatted.replace('[label, id]', '[id, label]')), false);
  assert.equal(schemasMatch(source, formatted.replace('unique(label)', 'unique(other)')), false);
});

test("disk comparison rejects missing or outdated generated schema and recognizes matching output", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'prisma-schema-check-'));
  const clientDir = path.join(root, 'generated');
  try {
    await mkdir(path.join(root, 'prisma'));
    await mkdir(clientDir);
    await writeFile(path.join(root, 'prisma', 'schema.prisma'), base);
    assert.equal(await generatedSchemaMatches(root, clientDir), false);
    await writeFile(path.join(clientDir, 'schema.prisma'), base.replace('label String', 'label Int'));
    assert.equal(await generatedSchemaMatches(root, clientDir), false);
    await writeFile(path.join(clientDir, 'schema.prisma'), `// formatted\n${base}`);
    assert.equal(await generatedSchemaMatches(root, clientDir), true);
  } finally {
    // Only the exact temporary files created by this test are removed.
    await rm(path.join(root, 'prisma', 'schema.prisma'), { force: true });
    await rm(path.join(clientDir, 'schema.prisma'), { force: true });
    await rmdir(clientDir);
    await rmdir(path.join(root, 'prisma'));
    await rmdir(root);
  }
});
