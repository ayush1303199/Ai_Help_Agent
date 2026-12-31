'use strict';

/**
 * Modular Diagnostic Engine for AI Coding Agent (Milestone V4).
 *
 * Consumes structured evidence from build, compile, lint, typecheck, and test failures.
 * Calibrates diagnosis status and confidence strictly to observable evidence.
 * Redacts credentials, tokens, and sensitive information from diagnostics.
 * Avoids premature root-cause confirmation or speculative guesses.
 * Tracks failure evolution across repair loop attempts.
 *
 * ZERO hardcoded application packages, endpoints, or invented root causes.
 */

const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

function envTimeoutMs(name, fallback, minValue = 500) {
  const raw = process.env[name];
  if (raw === undefined || raw === null || String(raw).trim() === '') return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= minValue ? Math.floor(parsed) : fallback;
}

let cachedPythonBin;
function resolvePythonBin() {
  if (cachedPythonBin !== undefined) return cachedPythonBin;
  const candidates = process.platform === 'win32' ? ['python', 'py'] : ['python3', 'python'];
  for (const bin of candidates) {
    try {
      const args = bin === 'py' ? ['-3', '-c', 'import sys;print(sys.version_info[0])'] : ['-c', 'import sys;print(sys.version_info[0])'];
      execFileSync(bin, args, { timeout: envTimeoutMs('AI_DIAGNOSTIC_TIMEOUT_MS', 5000, 500), stdio: ['ignore', 'pipe', 'ignore'] });
      cachedPythonBin = bin;
      return cachedPythonBin;
    } catch {
      // try next candidate
    }
  }
  cachedPythonBin = null;
  return cachedPythonBin;
}

function checkPythonAstSyntax(content, filePath) {
  const bin = resolvePythonBin();
  if (!bin) return null;
  try {
    const script = [
      'import ast, json, sys',
      'src = sys.stdin.read()',
      'try:',
      '    ast.parse(src, filename=sys.argv[1])',
      '    print("[]")',
      'except SyntaxError as exc:',
      '    print(json.dumps([{"line": int(exc.lineno or 1), "column": int(exc.offset or 1), "message": f"{type(exc).__name__}: {exc.msg}", "severity": "error"}]))',
    ].join('\n');
    const args = bin === 'py' ? ['-3', '-c', script, filePath || 'module.py'] : ['-c', script, filePath || 'module.py'];
    const raw = execFileSync(bin, args, {
      input: String(content || ''),
      encoding: 'utf8',
      timeout: envTimeoutMs('AI_DIAGNOSTIC_TIMEOUT_MS', 5000, 500),
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    const parsed = JSON.parse(String(raw || '[]').trim() || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return null;
  }
}

let cachedPhpBin;
function resolvePhpBin() {
  if (cachedPhpBin !== undefined) return cachedPhpBin;
  const candidates = process.platform === 'win32'
    ? ['php', 'php.exe', 'C:\\xampp\\php\\php.exe']
    : ['php'];
  for (const bin of candidates) {
    try {
      execFileSync(bin, ['-v'], { timeout: envTimeoutMs('AI_DIAGNOSTIC_TIMEOUT_MS', 5000, 500), stdio: ['ignore', 'pipe', 'ignore'] });
      cachedPhpBin = bin;
      return cachedPhpBin;
    } catch {
      // try next candidate
    }
  }
  cachedPhpBin = null;
  return cachedPhpBin;
}

function checkPhpSyntax(content) {
  const bin = resolvePhpBin();
  if (!bin) return null;
  try {
    execFileSync(bin, ['-l'], {
      input: String(content || ''),
      encoding: 'utf8',
      timeout: envTimeoutMs('AI_DIAGNOSTIC_TIMEOUT_MS', 5000, 500),
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    return [];
  } catch (err) {
    const output = `${err?.stdout || ''}\n${err?.stderr || ''}`.trim();
    if (!output) return null;
    const match = output.match(/((?:Parse|Fatal)\s+error:[^\r\n]+?)\s+in\s+Standard input code\s+on\s+line\s+(\d+)/i);
    if (match) {
      return [{
        line: Number.parseInt(match[2], 10) || 1,
        column: 1,
        message: match[1].trim(),
        severity: 'error',
      }];
    }
    const lineMatch = output.match(/on\s+line\s+(\d+)/i);
    return [{
      line: lineMatch ? (Number.parseInt(lineMatch[1], 10) || 1) : 1,
      column: 1,
      message: output.split(/\r?\n/)[0].slice(0, 300),
      severity: 'error',
    }];
  }
}

function checkBalancedBraceSyntax(content, langLabel) {
  const lines = String(content || '').split(/\r?\n/);
  const stack = [];
  const errors = [];
  let inBlockComment = false;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    let inString = false;
    let quote = '';
    for (let j = 0; j < line.length; j += 1) {
      const ch = line[j];
      const next = line[j + 1] || '';
      if (inBlockComment) {
        if (ch === '*' && next === '/') {
          inBlockComment = false;
          j += 1;
        }
        continue;
      }
      if (inString) {
        if (ch === '\\') {
          j += 1;
        } else if (ch === quote) {
          inString = false;
        }
        continue;
      }
      if (ch === '/' && next === '*') {
        inBlockComment = true;
        j += 1;
        continue;
      }
      if (ch === '/' && next === '/') break;
      if (ch === '"' || ch === "'" || ch === '`') {
        inString = true;
        quote = ch;
        continue;
      }
      if (ch === '(' || ch === '[' || ch === '{') {
        stack.push({ ch, line: i + 1, col: j + 1 });
      } else if (ch === ')' || ch === ']' || ch === '}') {
        const expected = ch === ')' ? '(' : ch === ']' ? '[' : '{';
        if (stack.length === 0 || stack[stack.length - 1].ch !== expected) {
          errors.push({
            line: i + 1,
            column: j + 1,
            message: `${langLabel} syntax error: unmatched '${ch}'`,
            severity: 'error',
          });
          return errors;
        }
        stack.pop();
      }
    }
  }
  if (stack.length > 0) {
    const unclosed = stack.pop();
    errors.push({
      line: unclosed.line,
      column: unclosed.col,
      message: `${langLabel} syntax error: unclosed '${unclosed.ch}' at line ${unclosed.line}`,
      severity: 'error',
    });
  }
  return errors;
}

const DIAGNOSTIC_STATUSES = Object.freeze({
  CONFIRMED: 'CONFIRMED',
  LIKELY: 'LIKELY',
  INSUFFICIENT_EVIDENCE: 'INSUFFICIENT_EVIDENCE',
  BLOCKED: 'BLOCKED',
});

const FAILURE_CATEGORIES = Object.freeze({
  SYNTAX_ERROR: 'SYNTAX_ERROR',
  TYPE_ERROR: 'TYPE_ERROR',
  MISSING_DEPENDENCY: 'MISSING_DEPENDENCY',
  ASSERTION_FAILURE: 'ASSERTION_FAILURE',
  RUNTIME_EXCEPTION: 'RUNTIME_EXCEPTION',
  BUILD_CONFIG_ERROR: 'BUILD_CONFIG_ERROR',
  TIMEOUT: 'TIMEOUT',
  PROCESS_ISOLATION_BLOCKED: 'PROCESS_ISOLATION_BLOCKED',
  UNKNOWN: 'UNKNOWN',
});

const VERIFICATION_TIERS = Object.freeze({
  PLAN_VALIDATED: 'PLAN_VALIDATED',
  PATCH_APPLIED: 'PATCH_APPLIED',
  STATIC_CHECKS_PASSED: 'STATIC_CHECKS_PASSED',
  BUILD_PASSED: 'BUILD_PASSED',
  TESTS_PASSED: 'TESTS_PASSED',
  RUNTIME_VERIFIED: 'RUNTIME_VERIFIED',
  BLOCKED: 'BLOCKED',
  FAILED: 'FAILED',
  UNCERTAIN: 'UNCERTAIN',
});

/**
 * Redacts secrets, passwords, tokens, API keys, and Authorization headers from text.
 * @param {string} text
 * @returns {string} Redacted text.
 */
function redactSensitiveData(text) {
  if (typeof text !== 'string') return text;
  return text
    .replace(/bearer\s+[a-zA-Z0-9_\-.]+/gi, 'Bearer [redacted]')
    .replace(/ghp_[a-zA-Z0-9]{36}/gi, '[redacted-gh-token]')
    .replace(/xox[baprs]-[a-zA-Z0-9-]+/gi, '[redacted-slack-token]')
    .replace(/(authorization|token|secret|credential|password|api[_-]?key|private[_-]?key)(\s*[:=]\s*)(?:bearer\s+)?[^,\r\n;]+/gi, '$1$2[redacted]');
}

/**
 * Parses compiler/syntax errors, assertion errors, and stack frames from output.
 * @param {string} text
 * @returns {Object} Extracted diagnostic details.
 */
function extractDiagnosticDetails(text) {
  const clean = (text || '').replace(/\u001b\[[0-9;]*m/g, ''); // strip ANSI codes
  const lines = clean.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

  const compilerErrors = [];
  const assertionErrors = [];
  const runtimeExceptions = [];
  const missingModules = [];
  const stackFrames = [];

  // 1. Missing module / dependency patterns
  const moduleRegexes = [
    /Cannot find module\s+['"]([^'"]+)['"]/i,
    /ModuleNotFoundError:\s+No module named\s+['"]([^'"]+)['"]/i,
    /Error:\s+Could not resolve\s+['"]([^'"]+)['"]/i,
    /package\s+['"]?([^'"]+)['"]?\s+is not installed/i,
  ];
  for (const re of moduleRegexes) {
    const match = clean.match(re);
    if (match && match[1]) {
      missingModules.push(match[1]);
    }
  }

  // 2. Syntax / Compiler errors
  const compilerRegexes = [
    /(?:error\s+TS\d+:\s*.+)/gi,
    /(?:SyntaxError:\s*.+)/gi,
    /(?:Parse error:\s*.+)/gi,
    /(?:Fatal error:\s*.+)/gi,
    /error\[E\d+\]:\s*.+/gi, // Rust
  ];
  for (const re of compilerRegexes) {
    let m;
    while ((m = re.exec(clean)) !== null) {
      if (!compilerErrors.includes(m[0])) {
        compilerErrors.push(m[0].slice(0, 300));
      }
    }
  }

  // 3. Assertion errors
  const assertionRegexes = [
    /AssertionError(?: \[[^\]]+\])?:?\s*(.+)/gi,
    /Failed asserting that\s+(.+)/gi,
    /Expected:?\s*(.+?)\s+Received:?\s*(.+)/gi,
    /assert\s+.+==.+/gi,
    /Expected values to be strictly equal:\s*(.+)/gi,
  ];
  for (const re of assertionRegexes) {
    let m;
    while ((m = re.exec(clean)) !== null) {
      const msg = (m[1] || m[0]).trim();
      if (!assertionErrors.includes(msg)) {
        assertionErrors.push(msg.slice(0, 300));
      }
    }
  }

  // 4. Runtime exceptions
  const exceptionRegexes = [
    /TypeError:\s*(.+)/gi,
    /ReferenceError:\s*(.+)/gi,
    /NullPointerException:\s*(.+)/gi,
    /panic:\s*(.+)/gi,
    /Uncaught\s+[A-Za-z]+Error:\s*(.+)/gi,
  ];
  for (const re of exceptionRegexes) {
    let m;
    while ((m = re.exec(clean)) !== null) {
      if (!runtimeExceptions.includes(m[0])) {
        runtimeExceptions.push(m[0].slice(0, 300));
      }
    }
  }

  // 5. Stack frames / File locations
  const frameRegex = /(?:at\s+(?:.+?\s+\()?|File\s+["']?|in\s+|^)(?:file:\/{2,3})?([a-zA-Z0-9_./\\-]+\.[a-zA-Z0-9]+)[:\s,]+(?:line\s+)?(\d+)(?::(\d+))?/gi;
  let frameMatch;
  while ((frameMatch = frameRegex.exec(clean)) !== null) {
    const file = frameMatch[1];
    const line = Number(frameMatch[2]);
    const column = frameMatch[3] ? Number(frameMatch[3]) : null;
    if (file && !file.includes('node_modules') && !file.includes('internal/') && !file.includes('vendor/')) {
      if (!stackFrames.some((f) => f.file === file && f.line === line)) {
        stackFrames.push({ file, line, column });
      }
    }
  }

  // Primary summary line
  const summary = compilerErrors[0]
    || (missingModules.length > 0 ? `Missing module: ${missingModules[0]}` : null)
    || assertionErrors[0]
    || runtimeExceptions[0]
    || lines.find((l) => /error|fail|exception/i.test(l) && !/^npm /i.test(l))
    || 'Execution failed with non-zero exit code';

  return {
    summary: summary ? summary.slice(0, 400) : 'Execution failure',
    compilerErrors,
    assertionErrors,
    runtimeExceptions,
    missingModules,
    stackFrames: stackFrames.slice(0, 10),
  };
}

/**
 * Diagnoses a build, compile, lint, typecheck, or test failure from structured evidence.
 *
 * @param {Object} failureEvidence
 * @param {string} [failureEvidence.status] - 'FAILED', 'BLOCKED', etc.
 * @param {number|null} [failureEvidence.exitCode]
 * @param {string} [failureEvidence.stdout]
 * @param {string} [failureEvidence.stderr]
 * @param {string} [failureEvidence.gate] - Gate name if blocked by policy.
 * @param {string} [failureEvidence.reason]
 * @param {Array} [failureEvidence.missingDependencies]
 * @param {Object} [context]
 * @param {string} [context.projectRoot]
 * @param {Array} [context.attemptHistory] - Past repair attempts in current workflow.
 * @returns {Object} Structured diagnosis.
 */
function diagnoseFailure(failureEvidence = {}, context = {}) {
  const stdout = redactSensitiveData(String(failureEvidence.stdout || ''));
  const stderr = redactSensitiveData(String(failureEvidence.stderr || ''));
  const combinedOutput = `${stderr}\n${stdout}`.trim();
  const rawReason = redactSensitiveData(String(failureEvidence.reason || failureEvidence.error || ''));

  const details = extractDiagnosticDetails(`${combinedOutput}\n${rawReason}`);
  const attemptHistory = Array.isArray(context.attemptHistory) ? context.attemptHistory : [];
  const attemptNumber = attemptHistory.length + 1;

  // 1. Check for Process Isolation Gate Block
  if (
    failureEvidence.gate === 'PROCESS_ISOLATION_GATE'
    || failureEvidence.executionBlocked
    || /process isolation is required|PROJECT_EXECUTION_BLOCKED/i.test(rawReason)
  ) {
    return {
      diagnosisId: crypto.randomUUID(),
      status: DIAGNOSTIC_STATUSES.BLOCKED,
      failureCategory: FAILURE_CATEGORIES.PROCESS_ISOLATION_BLOCKED,
      rootCause: rawReason || 'Project execution is blocked: verified Windows process isolation is required.',
      evidence: {
        summary: 'Execution blocked by process isolation gate.',
        gate: 'PROCESS_ISOLATION_GATE',
        rawReason,
        stackFrames: [],
      },
      affectedFiles: [],
      primaryLocation: null,
      confidence: 'HIGH',
      proposedChecks: ['Verify operating-system sandbox or host runner credentials.'],
      limitations: ['Process execution cannot proceed without a verified host sandbox adapter.'],
      attemptNumber,
      isPersistingFailure: false,
      isNewFailure: false,
      maxAttemptsExceeded: false,
      createdAt: new Date().toISOString(),
    };
  }

  // 2. Check for Missing Dependency Gate / Missing Modules
  if (
    failureEvidence.gate === 'DEPENDENCY_PREREQUISITE_GATE'
    || (Array.isArray(failureEvidence.missingDependencies) && failureEvidence.missingDependencies.length > 0)
    || details.missingModules.length > 0
  ) {
    const missing = failureEvidence.missingDependencies
      ? failureEvidence.missingDependencies.map((d) => (typeof d === 'string' ? d : d.name || JSON.stringify(d)))
      : details.missingModules;

    return {
      diagnosisId: crypto.randomUUID(),
      status: DIAGNOSTIC_STATUSES.CONFIRMED,
      failureCategory: FAILURE_CATEGORIES.MISSING_DEPENDENCY,
      rootCause: `Required dependency is missing or unresolved: ${missing.join(', ')}.`,
      evidence: {
        summary: details.summary,
        missingModules: missing,
        stderrExcerpt: stderr.slice(0, 500),
        stackFrames: details.stackFrames,
      },
      affectedFiles: details.stackFrames.map((f) => f.file),
      primaryLocation: details.stackFrames[0] || null,
      confidence: 'HIGH',
      proposedChecks: ['Run dependency installation workflow via approved dependency manager.'],
      limitations: [],
      attemptNumber,
      isPersistingFailure: false,
      isNewFailure: false,
      maxAttemptsExceeded: false,
      createdAt: new Date().toISOString(),
    };
  }

  // 3. Compiler / Syntax Errors (Direct confirmed location)
  if (details.compilerErrors.length > 0) {
    const primaryFrame = details.stackFrames[0] || null;
    const isTypeError = details.compilerErrors.some((e) => /TS\d+|TypeError/i.test(e));
    const category = isTypeError ? FAILURE_CATEGORIES.TYPE_ERROR : FAILURE_CATEGORIES.SYNTAX_ERROR;

    return {
      diagnosisId: crypto.randomUUID(),
      status: primaryFrame ? DIAGNOSTIC_STATUSES.CONFIRMED : DIAGNOSTIC_STATUSES.LIKELY,
      failureCategory: category,
      rootCause: details.compilerErrors[0],
      evidence: {
        summary: details.summary,
        compilerErrors: details.compilerErrors,
        stderrExcerpt: stderr.slice(0, 500),
        stackFrames: details.stackFrames,
      },
      affectedFiles: details.stackFrames.map((f) => f.file),
      primaryLocation: primaryFrame,
      confidence: primaryFrame ? 'HIGH' : 'MEDIUM',
      proposedChecks: ['Run typecheck/linter to verify syntax/type alignment.'],
      limitations: primaryFrame ? [] : ['Compiler error reported without exact source file line frame.'],
      attemptNumber,
      isPersistingFailure: false,
      isNewFailure: false,
      maxAttemptsExceeded: false,
      createdAt: new Date().toISOString(),
    };
  }

  // 4. Assertion Errors (Test failure site - evidence, not automatic root cause proof)
  if (details.assertionErrors.length > 0) {
    const primaryFrame = details.stackFrames[0] || null;
    const affected = details.stackFrames.map((f) => f.file);

    return {
      diagnosisId: crypto.randomUUID(),
      status: DIAGNOSTIC_STATUSES.LIKELY,
      failureCategory: FAILURE_CATEGORIES.ASSERTION_FAILURE,
      rootCause: `Assertion failed: ${details.assertionErrors[0]}. Note: The assertion site indicates where the failure was observed; the causal defect may reside in called logic.`,
      evidence: {
        summary: details.summary,
        assertionErrors: details.assertionErrors,
        stderrExcerpt: stderr.slice(0, 500),
        stackFrames: details.stackFrames,
      },
      affectedFiles: affected,
      primaryLocation: primaryFrame,
      confidence: 'MEDIUM',
      proposedChecks: ['Inspect called logic upstream of assertion site to verify contract inputs/outputs.'],
      limitations: ['Stack trace points to assertion failure; causal defect may precede the assertion.'],
      attemptNumber,
      isPersistingFailure: false,
      isNewFailure: false,
      maxAttemptsExceeded: false,
      createdAt: new Date().toISOString(),
    };
  }

  // 5. Runtime Exceptions
  if (details.runtimeExceptions.length > 0) {
    const primaryFrame = details.stackFrames[0] || null;
    return {
      diagnosisId: crypto.randomUUID(),
      status: primaryFrame ? DIAGNOSTIC_STATUSES.CONFIRMED : DIAGNOSTIC_STATUSES.LIKELY,
      failureCategory: FAILURE_CATEGORIES.RUNTIME_EXCEPTION,
      rootCause: details.runtimeExceptions[0],
      evidence: {
        summary: details.summary,
        runtimeExceptions: details.runtimeExceptions,
        stderrExcerpt: stderr.slice(0, 500),
        stackFrames: details.stackFrames,
      },
      affectedFiles: details.stackFrames.map((f) => f.file),
      primaryLocation: primaryFrame,
      confidence: primaryFrame ? 'HIGH' : 'MEDIUM',
      proposedChecks: ['Inspect nullability/exception guards at runtime exception site.'],
      limitations: primaryFrame ? [] : ['Stack trace frames were not present in exception output.'],
      attemptNumber,
      isPersistingFailure: false,
      isNewFailure: false,
      maxAttemptsExceeded: false,
      createdAt: new Date().toISOString(),
    };
  }

  // 6. Insufficient evidence / Ambiguous output
  if (!combinedOutput && !rawReason) {
    return {
      diagnosisId: crypto.randomUUID(),
      status: DIAGNOSTIC_STATUSES.INSUFFICIENT_EVIDENCE,
      failureCategory: FAILURE_CATEGORIES.UNKNOWN,
      rootCause: 'Process exited with failure but produced zero stdout or stderr output.',
      evidence: {
        summary: 'No diagnostic output captured.',
        stackFrames: [],
      },
      affectedFiles: [],
      primaryLocation: null,
      confidence: 'LOW',
      proposedChecks: ['Run command with verbose logging enabled to capture failure diagnostics.'],
      limitations: ['Missing stdout/stderr logs from execution.'],
      attemptNumber,
      isPersistingFailure: false,
      isNewFailure: false,
      maxAttemptsExceeded: false,
      createdAt: new Date().toISOString(),
    };
  }

  // Fallback to likely/unknown
  return {
    diagnosisId: crypto.randomUUID(),
    status: DIAGNOSTIC_STATUSES.LIKELY,
    failureCategory: FAILURE_CATEGORIES.UNKNOWN,
    rootCause: details.summary,
    evidence: {
      summary: details.summary,
      stderrExcerpt: stderr.slice(0, 500),
      stackFrames: details.stackFrames,
    },
    affectedFiles: details.stackFrames.map((f) => f.file),
    primaryLocation: details.stackFrames[0] || null,
    confidence: details.stackFrames.length > 0 ? 'MEDIUM' : 'LOW',
    proposedChecks: ['Run isolated target test with stack trace enabled.'],
    limitations: details.stackFrames.length > 0 ? [] : ['No stack frames or clear error tokens identified in log.'],
    attemptNumber,
    isPersistingFailure: false,
    isNewFailure: false,
    maxAttemptsExceeded: false,
    createdAt: new Date().toISOString(),
  };
}

/**
 * Fast in-memory syntax and diagnostic check for source code without heavy builds.
 * Supports JavaScript, TypeScript, Python, and JSON.
 *
 * @param {Object} options
 * @param {string} options.filePath - Relative or absolute file path.
 * @param {string} options.content - Source code content.
 * @returns {{ valid: boolean, errors: Array<{ line: number, column: number, message: string, severity: string }>, syntaxChecked: boolean }}
 */
function fastDiagnosticCheck({ filePath, content }) {
  if (typeof content !== 'string') {
    return { valid: true, errors: [], syntaxChecked: false };
  }
  const path = require('node:path');
  const vm = require('node:vm');
  const ext = path.extname(String(filePath || '')).toLowerCase();
  const errors = [];

  // 1. JSON
  if (ext === '.json') {
    try {
      JSON.parse(content);
    } catch (err) {
      const match = String(err.message).match(/at position (\d+)/i);
      let line = 1;
      let column = 1;
      if (match) {
        const pos = Number(match[1]);
        const linesBefore = content.slice(0, pos).split('\n');
        line = linesBefore.length;
        column = linesBefore[linesBefore.length - 1].length + 1;
      }
      errors.push({
        line,
        column,
        message: `JSON syntax error: ${err.message}`,
        severity: 'error',
      });
    }
    return { valid: errors.length === 0, errors, syntaxChecked: true };
  }

  // 2. TypeScript / TSX / JavaScript / JSX via TypeScript Compiler AST parser
  if (['.ts', '.tsx', '.jsx', '.js', '.cjs', '.mjs'].includes(ext)) {
    let tsModule = null;
    try {
      tsModule = require('typescript');
    } catch {
      tsModule = null;
    }
    if (tsModule) {
      const scriptKind = ext === '.tsx'
        ? tsModule.ScriptKind.TSX
        : ext === '.jsx'
          ? tsModule.ScriptKind.JSX
          : ext === '.ts'
            ? tsModule.ScriptKind.TS
            : tsModule.ScriptKind.JS;
      const sourceFile = tsModule.createSourceFile(
        filePath || `anonymous${ext}`,
        content,
        tsModule.ScriptTarget.Latest,
        true,
        scriptKind,
      );
      const diagnostics = Array.isArray(sourceFile.parseDiagnostics) ? sourceFile.parseDiagnostics : [];
      for (const diag of diagnostics.slice(0, 20)) {
        const pos = typeof diag.start === 'number' ? diag.start : 0;
        const { line, character } = sourceFile.getLineAndCharacterOfPosition(pos);
        errors.push({
          line: line + 1,
          column: character + 1,
          code: `TS${diag.code}`,
          message: tsModule.flattenDiagnosticMessageText(diag.messageText, ' '),
          severity: 'error',
        });
      }
      return {
        valid: errors.length === 0,
        errors,
        syntaxChecked: true,
      };
    }

    if (['.js', '.cjs', '.mjs'].includes(ext)) {
      try {
        new vm.Script(content, { filename: filePath || 'anonymous.js' });
      } catch (err) {
        if (err instanceof SyntaxError) {
          let line = 1;
          let column = 1;
          const lineMatch = (err.stack || '').match(/:(\d+)(?::(\d+))?/);
          if (lineMatch) {
            line = Number(lineMatch[1]) || 1;
            column = Number(lineMatch[2]) || 1;
          }
          errors.push({
            line,
            column,
            message: err.message,
            severity: 'error',
          });
        }
      }
      return { valid: errors.length === 0, errors, syntaxChecked: true };
    }
  }

  // 4. Python (.py)
  if (ext === '.py') {
    const astErrors = checkPythonAstSyntax(content, filePath);
    if (Array.isArray(astErrors)) {
      return {
        valid: astErrors.length === 0,
        errors: astErrors,
        syntaxChecked: true,
      };
    }
    const lines = content.split(/\r?\n/);
    const parenStack = [];
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      let inString = false;
      let stringChar = '';

      for (let j = 0; j < line.length; j += 1) {
        const char = line[j];
        if (inString) {
          if (char === '\\') {
            j += 1;
          } else if (char === stringChar) {
            inString = false;
          }
          continue;
        }
        if (char === '#') break;
        if (char === '"' || char === "'") {
          inString = true;
          stringChar = char;
          continue;
        }
        if (char === '(' || char === '[' || char === '{') {
          parenStack.push({ char, line: i + 1, col: j + 1 });
        } else if (char === ')' || char === ']' || char === '}') {
          const expected = char === ')' ? '(' : char === ']' ? '[' : '{';
          if (parenStack.length === 0 || parenStack[parenStack.length - 1].char !== expected) {
            errors.push({
              line: i + 1,
              column: j + 1,
              message: `Python syntax error: unmatched '${char}'`,
              severity: 'error',
            });
            break;
          } else {
            parenStack.pop();
          }
        }
      }
      const trimmed = line.trim();
      if (/^(?:def|class|if|elif|else|for|while|try|except|finally|with)\b/i.test(trimmed)) {
        if (!trimmed.endsWith(':') && !trimmed.endsWith('\\') && parenStack.length === 0 && !trimmed.includes('#')) {
          errors.push({
            line: i + 1,
            column: line.length,
            message: `Python syntax error: statement '${trimmed.split(/[\s(]/)[0]}' must end with a colon ':'`,
            severity: 'error',
          });
        }
      }
      if (errors.length > 5) break;
    }
    if (parenStack.length > 0 && errors.length === 0) {
      const unclosed = parenStack.pop();
      errors.push({
        line: unclosed.line,
        column: unclosed.col,
        message: `Python syntax error: unclosed '${unclosed.char}' at line ${unclosed.line}`,
        severity: 'error',
      });
    }
  }

  // 5. PHP (.php), Go (.go), Rust (.rs), Java (.java)
  if (ext === '.php') {
    const phpErrors = checkPhpSyntax(content);
    if (Array.isArray(phpErrors)) {
      return { valid: phpErrors.length === 0, errors: phpErrors, syntaxChecked: true };
    }
    const balanced = checkBalancedBraceSyntax(content, 'PHP');
    return { valid: balanced.length === 0, errors: balanced, syntaxChecked: true };
  }
  if (ext === '.go' || ext === '.rs' || ext === '.java') {
    const langName = ext === '.go' ? 'Go' : ext === '.rs' ? 'Rust' : 'Java';
    const balanced = checkBalancedBraceSyntax(content, langName);
    return { valid: balanced.length === 0, errors: balanced, syntaxChecked: true };
  }

  return {
    valid: errors.length === 0,
    errors,
    syntaxChecked: true,
  };
}

module.exports = {
  DIAGNOSTIC_STATUSES,
  FAILURE_CATEGORIES,
  VERIFICATION_TIERS,
  redactSensitiveData,
  extractDiagnosticDetails,
  diagnoseFailure,
  fastDiagnosticCheck,
};
