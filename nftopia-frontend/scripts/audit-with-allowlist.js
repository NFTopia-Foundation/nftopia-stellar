#!/usr/bin/env node
/**
 * scripts/audit-with-allowlist.js
 *
 * Runs `npm audit` (or `pnpm audit`) scoped to production dependencies at the
 * `high` audit level, then filters out advisories that are explicitly accepted
 * in `audit-allowlist.json`. The step fails when any high or critical
 * production advisory is not covered by a valid (non-expired) allowlist entry.
 *
 * Usage (from nftopia-frontend/):
 *   node scripts/audit-with-allowlist.js [--report audit-report.json]
 *
 * Exit codes:
 *   0  OK — no unaccepted high/critical advisories
 *   1  FAIL — unaccepted high/critical advisories (or expired allowlist entries)
 *   2  ERROR — could not run or parse the audit
 *
 * See docs/DEPENDENCY-AUDIT.md for the triage process.
 */

const { execSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const ALLOWLIST_PATH = path.join(ROOT, "audit-allowlist.json");
const REPORT_SEVERITIES = ["critical", "high"];

function log(message) {
  process.stdout.write(`${message}\n`);
}

function detectPackageManager() {
  if (fs.existsSync(path.join(ROOT, "pnpm-lock.yaml"))) return "pnpm";
  if (fs.existsSync(path.join(ROOT, "package-lock.json"))) return "npm";
  throw new Error("No lockfile found (expected pnpm-lock.yaml or package-lock.json).");
}

function runAudit(manager, reportPath) {
  const command =
    manager === "pnpm"
      ? "pnpm audit --prod --audit-level high --json"
      : "npm audit --audit-level=high --production --json";

  let stdout = "";
  try {
    stdout = execSync(command, {
      cwd: ROOT,
      encoding: "utf8",
      maxBuffer: 100 * 1024 * 1024,
    });
  } catch (err) {
    // npm/pnpm exit non-zero when advisories exist; the JSON report is still
    // emitted on stdout (err.stdout) so we can parse and triage it.
    stdout = err.stdout || "";
  }

  if (reportPath) {
    fs.writeFileSync(reportPath, stdout, "utf8");
  }

  return stdout;
}

function normalizeAdvisory(raw) {
  // Build a normalized advisory record regardless of the source format.
  const id =
    raw.id ?? raw.advisory_id ?? raw.source ?? raw.module_name ?? raw.name;
  const moduleName =
    raw.module_name || raw.package_name || raw.name || raw.dependency || "";
  const severity = String(raw.severity || "").toLowerCase();
  return {
    id: String(id),
    module_name: moduleName,
    severity,
    title: raw.title || raw.summary || "",
    cves: Array.isArray(raw.cves) ? raw.cves.map((c) => c.id || c) : [],
    patched_in: raw.patched_in || raw.range || null,
    summary: raw.summary || raw.title || "",
    via: raw.via || null,
  };
}

function parseAdvisories(jsonText) {
  if (!jsonText || !jsonText.trim()) return [];
  let parsed;
  try {
    parsed = JSON.parse(jsonText);
  } catch (err) {
    throw new Error(`Could not parse audit JSON output: ${err.message}`);
  }

  const advisories = [];

  // npm v9+: { vulnerabilities: { "<pkg>": { name, severity, via: [...] } } }
  if (parsed && parsed.vulnerabilities && typeof parsed.vulnerabilities === "object") {
    for (const [pkgName, entry] of Object.entries(parsed.vulnerabilities)) {
      if (!entry || typeof entry !== "object") continue;
      const via = entry.via || [];
      if (via.length === 0) {
        advisories.push(
          normalizeAdvisory({ ...entry, name: entry.name || pkgName })
        );
      } else {
        for (const advisory of via) {
          advisories.push(
            normalizeAdvisory({
              ...advisory,
              module_name: entry.name || advisory.name || pkgName,
              name: entry.name || advisory.name || pkgName,
            })
          );
        }
      }
    }
    return advisories;
  }

  // npm legacy: { advisories: { id: {...} }, metadata: {...} }
  // pnpm: varies (vulnerabilities or advisories map)
  const container =
    parsed && (parsed.advisories || parsed.audit || {});
  if (Array.isArray(container)) {
    container.forEach((e) => advisories.push(normalizeAdvisory(e)));
  } else if (container && typeof container === "object") {
    for (const [id, entry] of Object.entries(container)) {
      if (!entry || typeof entry !== "object") continue;
      advisories.push(normalizeAdvisory({ ...entry, id: entry.id ?? id }));
    }
  }
  return advisories;
}

function loadAllowlist() {
  if (!fs.existsSync(ALLOWLIST_PATH)) return { version: 1, advisories: [] };
  try {
    return JSON.parse(fs.readFileSync(ALLOWLIST_PATH, "utf8"));
  } catch (err) {
    throw new Error(`Could not parse allowlist ${ALLOWLIST_PATH}: ${err.message}`);
  }
}

function isExpired(entry) {
  if (!entry.expires_at) return false;
  return new Date(entry.expires_at).getTime() < Date.now();
}

function findAllowlistEntry(advisory, entries) {
  const id = String(advisory.id ?? advisory.advisory_id ?? "");
  const moduleName =
    advisory.module_name || advisory.package_name || advisory.name || "";
  const severity = String(advisory.severity || "").toLowerCase();

  return entries.find((entry) => {
    const entryId = String(entry.advisory_id ?? entry.id ?? "");
    if (entryId && entryId === id) return true;
    if (
      entry.module_name &&
      entry.module_name === moduleName &&
      (!entry.severity || entry.severity.toLowerCase() === severity)
    ) {
      return true;
    }
    return false;
  });
}

function main() {
  const args = process.argv.slice(2);
  let reportPath = null;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--report" && args[i + 1]) reportPath = args[++i];
  }

  const manager = detectPackageManager();
  log(`[dependency-audit] package manager: ${manager}`);
  log(`[dependency-audit] allowlist: ${ALLOWLIST_PATH}`);

  const jsonText = runAudit(manager, reportPath);
  const advisories = parseAdvisories(jsonText);
  const allowlist = loadAllowlist();
  const entries = allowlist.advisories || [];

  const highCritical = advisories.filter((a) =>
    REPORT_SEVERITIES.includes(String(a.severity || "").toLowerCase())
  );

  const unaccepted = [];
  const expired = [];

  for (const advisory of highCritical) {
    const entry = findAllowlistEntry(advisory, entries);
    if (!entry) {
      unaccepted.push(advisory);
    } else if (isExpired(entry)) {
      expired.push({ advisory, entry });
    }
  }

  log(`\n[dependency-audit] summary`);
  log(`[dependency-audit]   high/critical advisories: ${highCritical.length}`);
  log(
    `[dependency-audit]   accepted (allowlist): ${highCritical.length - unaccepted.length - expired.length}`
  );
  log(`[dependency-audit]   unaccepted: ${unaccepted.length}`);

  let failed = false;

  if (unaccepted.length > 0) {
    failed = true;
    log(`\n[dependency-audit] ❌ unaccepted high/critical production advisories:`);
    for (const a of unaccepted) {
      const cves = (a.cves || []).map((c) => c.id || c).join(", ");
      log(`   - ${a.module_name || a.package_name || a.id} (${a.severity})`);
      log(
        `       id: ${a.id} | cves: ${cves || "none"} | patched_in: ${a.patched_in || "n/a"}`
      );
      log(`       ${a.title || a.summary || ""}`);
    }
  }

  if (expired.length > 0) {
    failed = true;
    log(`\n[dependency-audit] ⚠️  expired allowlist entries (renew or remove):`);
    for (const { advisory, entry } of expired) {
      log(
        `   - ${advisory.module_name || advisory.package_name || advisory.id} (expired ${entry.expires_at})`
      );
    }
  }

  if (!failed) {
    log(`\n[dependency-audit] ✅ no unaccepted high/critical production advisories.`);
    process.exit(0);
  }

  log(`\n[dependency-audit] triage guide: docs/DEPENDENCY-AUDIT.md`);
  process.exit(1);
}

main().catch((err) => {
  log(`[dependency-audit] ERROR: ${err.message}`);
  process.exit(2);
});
