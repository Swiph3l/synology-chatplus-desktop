import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { verifyBackport } from "./check-glib-backport.mjs";

export function classifyLinux(output, status) {
  const rows = output.trim().split(/\r?\n/).filter(Boolean).map(JSON.parse);
  const summary = rows.find((row) => row.type === "summary")?.fields
    ?.advisories;
  const errors = rows.filter((row) => row.fields?.severity === "error");
  assert.ok(
    summary && summary.errors === errors.length,
    "Incomplete Linux audit",
  );
  assert.equal(status, 0, "Linux dependency policy failed");
  assert.equal(errors.length, 0, "Linux dependency policy reported errors");
  return "PASS";
}

// The archive has its own inventory. The shipped graph always uses Cargo.lock as-is.
export function historicalRegistryLock({ package: pkg }) {
  return [
    "version = 4",
    "",
    "[[package]]",
    `name = "${pkg.name}"`,
    `version = "${pkg.version}"`,
    `source = "${pkg.registrySource}"`,
    `checksum = "${pkg.archiveSha256}"`,
    "",
  ].join("\n");
}

export function verifyRegistryAudit(report, status, manifest) {
  assert.ok(
    report?.vulnerabilities &&
      typeof report.vulnerabilities.found === "boolean",
    "Incomplete RustSec report",
  );
  assert.ok(
    Array.isArray(report.vulnerabilities.list),
    "Missing RustSec vulnerability list",
  );
  assert.equal(
    report.vulnerabilities.count,
    report.vulnerabilities.list.length,
    "Inconsistent RustSec vulnerability count",
  );
  assert.equal(
    report.vulnerabilities.found,
    false,
    "RustSec found a vulnerability",
  );
  assert.equal(
    report.vulnerabilities.list.length,
    0,
    "RustSec found a vulnerability",
  );
  assert.equal(status, 0, "RustSec audit failed");
  assert.ok(
    report.warnings &&
      typeof report.warnings === "object" &&
      !Array.isArray(report.warnings),
    "Missing RustSec warnings",
  );
  let backported = 0;
  for (const [kind, findings] of Object.entries(report.warnings)) {
    assert.ok(Array.isArray(findings), "Malformed RustSec warning list");
    for (const finding of findings) {
      assert.ok(
        finding?.advisory?.id && finding?.package?.name,
        "Malformed RustSec finding",
      );
      if (finding.package.name !== "glib") continue;
      assert.ok(manifest, "Unexpected advisory for the shipped glib crate");
      assert.equal(kind, "unsound", "Unreviewed glib advisory category");
      assert.equal(
        finding.advisory.id,
        manifest.advisory,
        "Unreviewed glib advisory",
      );
      assert.equal(
        finding.advisory.package,
        manifest.package.name,
        "Mismatched advisory package",
      );
      assert.equal(
        finding.advisory.informational,
        "unsound",
        "Unreviewed advisory classification",
      );
      assert.equal(
        finding.package.version,
        manifest.package.version,
        "Unreviewed glib version",
      );
      assert.equal(
        finding.package.source,
        manifest.package.registrySource,
        "Missing original registry identity",
      );
      backported++;
    }
  }
  assert.equal(
    backported,
    manifest ? 1 : 0,
    "The original glib advisory must remain visible before its verified backport is accepted",
  );
  return backported;
}

function run(args) {
  const result = spawnSync("cargo", args, {
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
  if (result.error)
    throw new Error("Cargo audit tool unavailable", { cause: result.error });
  return result;
}

async function audit() {
  const args = process.argv.slice(2);
  assert.ok(
    args.length === 0 ||
      (args.length === 2 && args[0] === "--advisory-db" && args[1]),
    "Usage: audit-linux.mjs [--advisory-db path]",
  );
  const { manifest, root, glib } = await verifyBackport({ metadata: true });
  const auditFile = (file, historicalManifest) => {
    const registry = run([
      "audit",
      "--json",
      "--file",
      file,
      ...(args.length ? ["--db", args[1]] : []),
    ]);
    if (registry.stderr) process.stderr.write(registry.stderr);
    return verifyRegistryAudit(
      JSON.parse(registry.stdout),
      registry.status,
      historicalManifest,
    );
  };
  auditFile(path.join(root, "src-tauri/Cargo.lock"));
  console.log(
    `Audited the release Cargo.lock with upstream glib ${glib.version}.`,
  );
  const temporary = await mkdtemp(path.join(tmpdir(), "chatplus-glib-audit-"));
  try {
    const inventory = path.join(temporary, "Cargo.lock");
    await writeFile(inventory, historicalRegistryLock(manifest));
    const reviewed = auditFile(inventory, manifest);
    console.log(
      `Historical glib ${manifest.package.version} registry inventory confirmed ${reviewed} archived advisory.`,
    );
    const policy = run([
      "deny",
      "--format",
      "json",
      "--manifest-path",
      path.join(root, "src-tauri/Cargo.toml"),
      "--config",
      path.join(root, "deny.toml"),
      "--target",
      "x86_64-unknown-linux-gnu",
      "--locked",
      "check",
      "advisories",
    ]);
    process.stdout.write(policy.stdout);
    process.stderr.write(policy.stderr);
    console.log(classifyLinux(policy.stderr, policy.status));
  } finally {
    assert.equal(
      path.dirname(temporary),
      path.resolve(tmpdir()),
      "Unexpected audit temporary directory",
    );
    assert.ok(
      path.basename(temporary).startsWith("chatplus-glib-audit-"),
      "Unexpected audit temporary directory",
    );
    await rm(temporary, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await audit();
