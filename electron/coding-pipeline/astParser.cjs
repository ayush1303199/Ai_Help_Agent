'use strict';

/**
 * AST Codebase Parser & Structural Analyzer (Phase 2).
 *
 * Provides high-fidelity AST parsing for TypeScript, JavaScript, Python, and other supported
 * languages to extract symbol hierarchies, class inheritance, method signatures,
 * file outlines, and intra-symbol call graphs (caller-callee relationships).
 */

const ts = require('typescript');

/**
 * Returns 1-based line number for a position in a TypeScript SourceFile.
 */
function getLineAndCol(sourceFile, pos) {
  const { line, character } = sourceFile.getLineAndCharacterOfPosition(pos);
  return { line: line + 1, column: character + 1 };
}

/**
 * Formats a TypeScript parameter list into a signature string e.g. "(req, res: Response)".
 */
function formatTsParams(sourceFile, parameters) {
  if (!parameters || parameters.length === 0) return '()';
  const paramTexts = parameters.map((p) => p.getText(sourceFile).trim());
  return `(${paramTexts.join(', ')})`;
}

/**
 * Extracts call expression callee name (e.g. "authenticate" from "authenticate(u, p)",
 * or "login" from "this.authService.login(u, p)").
 */
function getCalleeName(node) {
  if (!node || !node.expression) return null;
  if (ts.isIdentifier(node.expression)) {
    return node.expression.text;
  }
  if (ts.isPropertyAccessExpression(node.expression)) {
    return node.expression.name.text;
  }
  return null;
}

/**
 * Parses TypeScript / JavaScript source code via the TypeScript compiler AST parser.
 */
function parseTypeScriptAst(relativePath, content) {
  const isTsx = relativePath.endsWith('.tsx') || relativePath.endsWith('.jsx');
  const scriptKind = isTsx ? ts.ScriptKind.TSX : (relativePath.endsWith('.ts') ? ts.ScriptKind.TS : ts.ScriptKind.JS);

  const sourceFile = ts.createSourceFile(
    relativePath,
    content,
    ts.ScriptTarget.Latest,
    true,
    scriptKind
  );

  const symbols = [];
  const definitions = [];
  const references = [];
  const calls = [];
  const inheritance = [];
  const imports = [];
  const exports = [];
  const outline = [];

  function recordCall(callerName, calleeName, line) {
    if (!calleeName) return;
    // Filter out common language builtins/control constructs
    if (['require', 'import', 'console', 'log', 'warn', 'error', 'Promise', 'setTimeout', 'clearTimeout'].includes(calleeName)) {
      return;
    }
    calls.push({ caller: callerName || '<global>', callee: calleeName, line, path: relativePath });
    references.push({ name: calleeName, line, path: relativePath });
  }

  function walk(node, currentScope = null, currentOutlineParent = null) {
    const isExported = Boolean(
      node.modifiers && node.modifiers.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
    );
    const isAsync = Boolean(
      node.modifiers && node.modifiers.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword)
    );
    const isStatic = Boolean(
      node.modifiers && node.modifiers.some((m) => m.kind === ts.SyntaxKind.StaticKeyword)
    );

    // 1. Function Declarations
    if (ts.isFunctionDeclaration(node) && node.name) {
      const name = node.name.text;
      const { line, column } = getLineAndCol(sourceFile, node.getStart(sourceFile));
      const endLine = getLineAndCol(sourceFile, node.getEnd()).line;
      const signature = `${isAsync ? 'async ' : ''}function ${name}${formatTsParams(sourceFile, node.parameters)}`;

      const sym = {
        name,
        kind: 'function',
        path: relativePath,
        line,
        endLine,
        column,
        exported: isExported,
        isAsync,
        signature,
        parent: currentScope,
      };
      symbols.push(sym);
      definitions.push(sym);
      if (isExported) exports.push({ name, path: relativePath, line });

      const outlineItem = { name, kind: 'function', line, endLine, signature, children: [] };
      if (currentOutlineParent) currentOutlineParent.children.push(outlineItem);
      else outline.push(outlineItem);

      // Walk children with function scope
      ts.forEachChild(node, (child) => walk(child, name, outlineItem));
      return;
    }

    // 2. Class Declarations
    if (ts.isClassDeclaration(node) && node.name) {
      const name = node.name.text;
      const { line, column } = getLineAndCol(sourceFile, node.getStart(sourceFile));
      const endLine = getLineAndCol(sourceFile, node.getEnd()).line;

      let extendsClass = null;
      const implementsInterfaces = [];

      if (node.heritageClauses) {
        for (const clause of node.heritageClauses) {
          if (clause.token === ts.SyntaxKind.ExtendsKeyword) {
            for (const type of clause.types) {
              extendsClass = type.expression.getText(sourceFile);
              inheritance.push({ child: name, parent: extendsClass, kind: 'extends', path: relativePath, line });
            }
          } else if (clause.token === ts.SyntaxKind.ImplementsKeyword) {
            for (const type of clause.types) {
              const iface = type.expression.getText(sourceFile);
              implementsInterfaces.push(iface);
              inheritance.push({ child: name, parent: iface, kind: 'implements', path: relativePath, line });
            }
          }
        }
      }

      const signature = `class ${name}${extendsClass ? ` extends ${extendsClass}` : ''}`;
      const sym = {
        name,
        kind: 'class',
        path: relativePath,
        line,
        endLine,
        column,
        exported: isExported,
        extends: extendsClass,
        implements: implementsInterfaces,
        signature,
        parent: currentScope,
      };
      symbols.push(sym);
      definitions.push(sym);
      if (isExported) exports.push({ name, path: relativePath, line });

      const outlineItem = { name, kind: 'class', line, endLine, signature, children: [] };
      if (currentOutlineParent) currentOutlineParent.children.push(outlineItem);
      else outline.push(outlineItem);

      ts.forEachChild(node, (child) => walk(child, name, outlineItem));
      return;
    }

    // 3. Class Methods and Constructors
    if (ts.isMethodDeclaration(node) || ts.isConstructorDeclaration(node) || ts.isGetAccessor(node) || ts.isSetAccessor(node)) {
      const isConstructor = ts.isConstructorDeclaration(node);
      const isGetter = ts.isGetAccessor(node);
      const isSetter = ts.isSetAccessor(node);
      const rawName = isConstructor ? 'constructor' : (node.name ? node.name.getText(sourceFile) : 'anonymous');
      const name = currentScope ? `${currentScope}.${rawName}` : rawName;

      const { line, column } = getLineAndCol(sourceFile, node.getStart(sourceFile));
      const endLine = getLineAndCol(sourceFile, node.getEnd()).line;
      const kind = isConstructor ? 'constructor' : (isGetter ? 'getter' : (isSetter ? 'setter' : 'method'));
      const paramsText = formatTsParams(sourceFile, node.parameters);
      const signature = `${isStatic ? 'static ' : ''}${isAsync ? 'async ' : ''}${rawName}${paramsText}`;

      const sym = {
        name,
        rawName,
        kind,
        path: relativePath,
        line,
        endLine,
        column,
        exported: false,
        isAsync,
        isStatic,
        signature,
        parent: currentScope,
      };
      symbols.push(sym);
      definitions.push(sym);

      const outlineItem = { name: rawName, fullName: name, kind, line, endLine, signature, children: [] };
      if (currentOutlineParent) currentOutlineParent.children.push(outlineItem);
      else outline.push(outlineItem);

      ts.forEachChild(node, (child) => walk(child, name, outlineItem));
      return;
    }

    // 4. Interfaces
    if (ts.isInterfaceDeclaration(node)) {
      const name = node.name.text;
      const { line, column } = getLineAndCol(sourceFile, node.getStart(sourceFile));
      const endLine = getLineAndCol(sourceFile, node.getEnd()).line;
      const signature = `interface ${name}`;

      const sym = {
        name,
        kind: 'interface',
        path: relativePath,
        line,
        endLine,
        column,
        exported: isExported,
        signature,
        parent: currentScope,
      };
      symbols.push(sym);
      definitions.push(sym);
      if (isExported) exports.push({ name, path: relativePath, line });

      const outlineItem = { name, kind: 'interface', line, endLine, signature, children: [] };
      if (currentOutlineParent) currentOutlineParent.children.push(outlineItem);
      else outline.push(outlineItem);
      return;
    }

    // 5. Type Aliases
    if (ts.isTypeAliasDeclaration(node)) {
      const name = node.name.text;
      const { line, column } = getLineAndCol(sourceFile, node.getStart(sourceFile));
      const endLine = getLineAndCol(sourceFile, node.getEnd()).line;
      const signature = `type ${name}`;

      const sym = {
        name,
        kind: 'type',
        path: relativePath,
        line,
        endLine,
        column,
        exported: isExported,
        signature,
        parent: currentScope,
      };
      symbols.push(sym);
      definitions.push(sym);
      if (isExported) exports.push({ name, path: relativePath, line });

      const outlineItem = { name, kind: 'type', line, endLine, signature, children: [] };
      if (currentOutlineParent) currentOutlineParent.children.push(outlineItem);
      else outline.push(outlineItem);
      return;
    }

    // 6. Enum Declarations
    if (ts.isEnumDeclaration(node)) {
      const name = node.name.text;
      const { line, column } = getLineAndCol(sourceFile, node.getStart(sourceFile));
      const endLine = getLineAndCol(sourceFile, node.getEnd()).line;
      const signature = `enum ${name}`;

      const sym = {
        name,
        kind: 'enum',
        path: relativePath,
        line,
        endLine,
        column,
        exported: isExported,
        signature,
        parent: currentScope,
      };
      symbols.push(sym);
      definitions.push(sym);
      if (isExported) exports.push({ name, path: relativePath, line });

      const outlineItem = { name, kind: 'enum', line, endLine, signature, children: [] };
      if (currentOutlineParent) currentOutlineParent.children.push(outlineItem);
      else outline.push(outlineItem);
      return;
    }

    // 7. Variable Statements (Const / Let / Var / Arrow Functions)
    if (ts.isVariableStatement(node)) {
      for (const decl of node.declarationList.declarations) {
        if (ts.isIdentifier(decl.name)) {
          const name = decl.name.text;
          const { line, column } = getLineAndCol(sourceFile, decl.getStart(sourceFile));
          const endLine = getLineAndCol(sourceFile, decl.getEnd()).line;

          const isArrowOrFunc = decl.initializer && (ts.isArrowFunction(decl.initializer) || ts.isFunctionExpression(decl.initializer));
          const kind = isArrowOrFunc ? 'function' : 'const';
          let signature = `const ${name}`;
          if (isArrowOrFunc) {
            const funcInit = decl.initializer;
            const isFnAsync = Boolean(funcInit.modifiers && funcInit.modifiers.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword));
            signature = `${isFnAsync ? 'async ' : ''}(${name}) => ...`;
          }

          const sym = {
            name,
            kind,
            path: relativePath,
            line,
            endLine,
            column,
            exported: isExported,
            signature,
            parent: currentScope,
          };
          symbols.push(sym);
          definitions.push(sym);
          if (isExported) exports.push({ name, path: relativePath, line });

          const outlineItem = { name, kind, line, endLine, signature, children: [] };
          if (currentOutlineParent) currentOutlineParent.children.push(outlineItem);
          else outline.push(outlineItem);

          if (isArrowOrFunc) {
            const nextScope = currentScope ? `${currentScope}.${name}` : name;
            ts.forEachChild(decl.initializer, (child) => walk(child, nextScope, outlineItem));
          } else if (decl.initializer) {
            walk(decl.initializer, currentScope, currentOutlineParent);
          }
        } else if (decl.initializer) {
          walk(decl.initializer, currentScope, currentOutlineParent);
        }
      }
      return;
    }

    // 8. Call Expressions and Instantiations (Function/Constructor invocations)
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const callee = getCalleeName(node);
      if (callee) {
        const { line } = getLineAndCol(sourceFile, node.getStart(sourceFile));
        recordCall(currentScope, callee, line);
      }
    }

    // 9. Static Imports
    if (ts.isImportDeclaration(node)) {
      const specifier = node.moduleSpecifier.text;
      const { line } = getLineAndCol(sourceFile, node.getStart(sourceFile));
      imports.push({ source: specifier, specifier, path: relativePath, line });
      return;
    }

    ts.forEachChild(node, (child) => walk(child, currentScope, currentOutlineParent));
  }

  walk(sourceFile);

  return {
    path: relativePath,
    symbols,
    definitions,
    references,
    calls,
    inheritance,
    imports,
    exports,
    outline,
  };
}

/**
 * Parses Python source code into symbols, classes, methods, inheritance, and call graph.
 */
function parsePythonAst(relativePath, content) {
  const symbols = [];
  const definitions = [];
  const references = [];
  const calls = [];
  const inheritance = [];
  const imports = [];
  const exports = [];
  const outline = [];

  const lines = content.split(/\r?\n/);
  const classStack = []; // stack of { name, indent, outlineItem, sym }
  const defStack = []; // stack of { name, rawName, indent, outlineItem, sym }
  let lastCodeLine = 1;

  lines.forEach((lineText, idx) => {
    const lineNum = idx + 1;
    const trimmed = lineText.trim();
    if (!trimmed || trimmed.startsWith('#')) return;

    const indentMatch = lineText.match(/^([ \t]*)/);
    const indent = indentMatch ? indentMatch[1].length : 0;

    // Pop functions/methods if indent decreased or equal (ignoring decorators at same indent only after closing previous scope)
    while (defStack.length > 0 && indent <= defStack[defStack.length - 1].indent) {
      const poppedDef = defStack.pop();
      poppedDef.sym.endLine = lastCodeLine;
      poppedDef.outlineItem.endLine = lastCodeLine;
    }

    // Pop classes if indent decreased
    while (classStack.length > 0 && indent <= classStack[classStack.length - 1].indent) {
      const poppedClass = classStack.pop();
      poppedClass.sym.endLine = lastCodeLine;
      poppedClass.outlineItem.endLine = lastCodeLine;
    }

    lastCodeLine = lineNum;

    const currentClass = classStack.length > 0 ? classStack[classStack.length - 1].name : null;
    const currentDef = defStack.length > 0 ? defStack[defStack.length - 1].name : null;
    const currentOutlineParent = defStack.length > 0
      ? defStack[defStack.length - 1].outlineItem
      : (classStack.length > 0 ? classStack[classStack.length - 1].outlineItem : null);

    // 1. Python Class: class Foo(Bar, Baz):
    const classMatch = trimmed.match(/^class\s+([A-Za-z_][\w]*)(?:\s*\(([^)]*)\))?:/);
    if (classMatch) {
      const className = classMatch[1];
      const baseClassesRaw = classMatch[2] ? classMatch[2].split(',').map((b) => b.trim()).filter(Boolean) : [];

      for (const base of baseClassesRaw) {
        inheritance.push({ child: className, parent: base, kind: 'extends', path: relativePath, line: lineNum });
      }

      const signature = `class ${className}${baseClassesRaw.length ? `(${baseClassesRaw.join(', ')})` : ''}`;
      const sym = {
        name: className,
        kind: 'class',
        path: relativePath,
        line: lineNum,
        endLine: lineNum,
        column: indent + 1,
        exported: true,
        extends: baseClassesRaw[0] || null,
        signature,
        parent: currentDef || currentClass || null,
      };
      symbols.push(sym);
      definitions.push(sym);
      exports.push({ name: className, path: relativePath, line: lineNum });

      const outlineItem = { name: className, kind: 'class', line: lineNum, endLine: lineNum, signature, children: [] };
      if (currentOutlineParent) currentOutlineParent.children.push(outlineItem);
      else outline.push(outlineItem);

      classStack.push({ name: className, indent, outlineItem, sym });
      return;
    }

    // 2. Python Def: def func_name(a, b): or async def func_name(a, b):
    const defMatch = trimmed.match(/^(?:async\s+)?def\s+([A-Za-z_][\w]*)\s*\(([^)]*)\)(?:\s*->\s*[^:]+)?:/);
    if (defMatch) {
      const rawName = defMatch[1];
      const params = `(${defMatch[2] || ''})`;
      const isAsync = trimmed.startsWith('async ');
      const parentScope = currentDef || currentClass;
      const isMethod = Boolean(currentClass && !currentDef);
      const fullName = parentScope ? `${parentScope}.${rawName}` : rawName;
      const kind = isMethod ? (rawName === '__init__' ? 'constructor' : 'method') : 'function';
      const signature = `${isAsync ? 'async ' : ''}def ${rawName}${params}`;

      const sym = {
        name: fullName,
        rawName,
        kind,
        path: relativePath,
        line: lineNum,
        endLine: lineNum,
        column: indent + 1,
        exported: !rawName.startsWith('_'),
        isAsync,
        signature,
        parent: parentScope,
      };
      symbols.push(sym);
      definitions.push(sym);
      if (!isMethod && !currentDef && !rawName.startsWith('_')) {
        exports.push({ name: rawName, path: relativePath, line: lineNum });
      }

      const outlineItem = { name: rawName, fullName, kind, line: lineNum, endLine: lineNum, signature, children: [] };
      if (currentOutlineParent) currentOutlineParent.children.push(outlineItem);
      else outline.push(outlineItem);

      defStack.push({ name: fullName, rawName, indent, outlineItem, sym });
      return;
    }

    // 3. Python Imports: import foo / from foo import bar
    const importMatch = trimmed.match(/^(?:from\s+([^\s]+)\s+)?import\s+([^#]+)/);
    if (importMatch) {
      const source = importMatch[1] || importMatch[2].split(',')[0].trim().split(/\s+as\s+/)[0];
      imports.push({ source, specifier: source, path: relativePath, line: lineNum });
      return;
    }

    // 4. Function and method calls in Python: foo(x, y) or self.bar(x)
    const callerScope = currentDef || currentClass || '<module>';
    for (const callMatch of trimmed.matchAll(/\b([A-Za-z_][\w]*)\s*\(/g)) {
      const callee = callMatch[1];
      if (!['if', 'while', 'for', 'with', 'def', 'class', 'return', 'print', 'len', 'range', 'str', 'int', 'float', 'bool', 'dict', 'list', 'set', 'tuple', 'isinstance', 'issubclass', 'super'].includes(callee)) {
        calls.push({ caller: callerScope, callee, line: lineNum, path: relativePath });
        references.push({ name: callee, line: lineNum, path: relativePath });
      }
    }
  });

  while (defStack.length > 0) {
    const poppedDef = defStack.pop();
    poppedDef.sym.endLine = Math.max(poppedDef.sym.line, lastCodeLine);
    poppedDef.outlineItem.endLine = Math.max(poppedDef.outlineItem.line, lastCodeLine);
  }
  while (classStack.length > 0) {
    const poppedClass = classStack.pop();
    poppedClass.sym.endLine = Math.max(poppedClass.sym.line, lastCodeLine);
    poppedClass.outlineItem.endLine = Math.max(poppedClass.outlineItem.line, lastCodeLine);
  }

  return {
    path: relativePath,
    symbols,
    definitions,
    references,
    calls,
    inheritance,
    imports,
    exports,
    outline,
  };
}

/**
 * Universal fallback AST and symbol extractor for general languages
 * (.php, .go, .rs, .java, .cs, .kt, .kts, .swift, .rb, .cpp, .cc, .c, .h).
 */
function parseGeneralAst(relativePath, content) {
  const symbols = [];
  const definitions = [];
  const references = [];
  const calls = [];
  const inheritance = [];
  const imports = [];
  const exports = [];
  const outline = [];

  const ext = (relativePath.split('.').pop() || '').toLowerCase();
  const isRuby = ext === 'rb';
  const lines = content.split(/\r?\n/);
  const skipCallees = new Set(['if', 'for', 'while', 'switch', 'catch', 'fn', 'function', 'return', 'match', 'new', 'func', 'fun', 'sizeof', 'typeof']);
  const scopeStack = [];
  let braceDepth = 0;

  lines.forEach((lineText, idx) => {
    const lineNum = idx + 1;
    const trimmed = lineText.trim();
    if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('#')) return;

    const impMatch = trimmed.match(/^(?:use|import|package|require|require_relative|#include)\s+([^;{\s]+)/);
    if (impMatch) {
      imports.push({ source: impMatch[1], specifier: impMatch[1], path: relativePath, line: lineNum });
    }

    const structMatch = trimmed.match(/\b(?:abstract\s+|final\s+|sealed\s+|data\s+|open\s+|pub\s+|public\s+|internal\s+|private\s+)*(class|struct|interface|trait|enum|impl|protocol|actor|extension|namespace|module|object)\s+([A-Za-z_][\w:]*)(?:\s*(?:<[^>]+>)?\s*(?:extends|implements|:|<)\s*([A-Za-z_][\w\\, ]*))?/);
    const goFnMatch = !structMatch ? trimmed.match(/^func\s+(?:\(([^)]*)\)\s+)?([A-Za-z_][\w]*)\s*\(([^)]*)\)/) : null;
    const kotlinSwiftFnMatch = !structMatch && !goFnMatch
      ? trimmed.match(/(?:^|\s)(?:public|private|protected|internal|override|suspend|open|final|mutating|static|async|\s)*(?:fun|func)\s+(?:<[^>]+>\s*)?([A-Za-z_][\w]*)\s*\(([^)]*)\)/)
      : null;
    const cppMethodMatch = !structMatch && !goFnMatch && !kotlinSwiftFnMatch
      ? trimmed.match(/^(?:[\w:<>&*]+\s+)+([A-Za-z_][\w]*)::([A-Za-z_~][\w]*)\s*\(([^)]*)\)\s*(?:const\s*)?\{/)
      : null;
    const fnMatch = !structMatch && !goFnMatch && !kotlinSwiftFnMatch && !cppMethodMatch
      ? trimmed.match(/(?:^|\s)(?:public|private|protected|static|async|pub(?:\([^)]*\))?|override|virtual|\s)*(?:fn|function|def)\s+([A-Za-z_][\w?!]*)\s*(?:\(([^)]*)\))?/)
      : null;

    let pushedScope = null;
    if (structMatch) {
      const kind = structMatch[1];
      const name = structMatch[2];
      const parentClause = structMatch[3] ? structMatch[3].split(',')[0].trim() : null;
      if (parentClause) {
        inheritance.push({ child: name, parent: parentClause, kind: 'extends', path: relativePath, line: lineNum });
      }
      const sym = { name, kind, path: relativePath, line: lineNum, endLine: lineNum, signature: `${kind} ${name}` };
      symbols.push(sym);
      definitions.push(sym);
      const item = { name, kind, line: lineNum, endLine: lineNum, signature: `${kind} ${name}`, children: [] };
      if (scopeStack.length) scopeStack[scopeStack.length - 1].item.children.push(item);
      else outline.push(item);
      pushedScope = { name, item, sym, rubyBlock: isRuby };
    } else if (cppMethodMatch) {
      const owner = cppMethodMatch[1];
      const name = cppMethodMatch[2];
      const paramsText = cppMethodMatch[3] || '';
      const fullName = `${owner}.${name}`;
      const sym = { name: fullName, rawName: name, kind: 'method', parent: owner, path: relativePath, line: lineNum, endLine: lineNum, signature: `${owner}::${name}(${paramsText})` };
      symbols.push(sym);
      definitions.push(sym);
      const item = { name, fullName, kind: 'method', line: lineNum, endLine: lineNum, signature: sym.signature, children: [] };
      if (scopeStack.length) scopeStack[scopeStack.length - 1].item.children.push(item);
      else outline.push(item);
      pushedScope = { name: fullName, item, sym, rubyBlock: false };
    } else if (goFnMatch || kotlinSwiftFnMatch || fnMatch) {
      const name = goFnMatch
        ? goFnMatch[2]
        : (kotlinSwiftFnMatch ? kotlinSwiftFnMatch[1] : fnMatch[1]);
      const paramsText = goFnMatch
        ? goFnMatch[3]
        : (kotlinSwiftFnMatch ? (kotlinSwiftFnMatch[2] || '') : (fnMatch[2] || ''));
      const parentScope = scopeStack.length ? scopeStack[scopeStack.length - 1].name : null;
      const fullName = parentScope ? `${parentScope}.${name}` : name;
      const kind = parentScope ? 'method' : 'function';
      const sym = { name: fullName, rawName: name, kind, parent: parentScope, path: relativePath, line: lineNum, endLine: lineNum, signature: `${kind} ${name}(${paramsText})` };
      symbols.push(sym);
      definitions.push(sym);
      const item = { name, fullName, kind, line: lineNum, endLine: lineNum, signature: sym.signature, children: [] };
      if (scopeStack.length) scopeStack[scopeStack.length - 1].item.children.push(item);
      else outline.push(item);
      pushedScope = { name: fullName, item, sym, rubyBlock: isRuby };
    }

    const activeCaller = pushedScope ? pushedScope.name : (scopeStack.length ? scopeStack[scopeStack.length - 1].name : '<global>');
    const scanText = pushedScope && trimmed.includes('{') ? trimmed.slice(trimmed.indexOf('{') + 1) : (pushedScope ? '' : trimmed);
    for (const callMatch of scanText.matchAll(/\b([A-Za-z_$][\w$]*)\s*\(/g)) {
      const callee = callMatch[1];
      if (!skipCallees.has(callee)) {
        calls.push({ caller: activeCaller, callee, line: lineNum, path: relativePath });
        references.push({ name: callee, line: lineNum, path: relativePath });
      }
    }

    if (isRuby) {
      const indent = lineText.length - lineText.trimStart().length;
      if (pushedScope) {
        scopeStack.push({ ...pushedScope, startDepth: indent });
      } else if (/^end\b/.test(trimmed) && scopeStack.length > 0 && indent <= scopeStack[scopeStack.length - 1].startDepth) {
        const closed = scopeStack.pop();
        closed.sym.endLine = Math.max(closed.sym.line, lineNum);
        closed.item.endLine = Math.max(closed.item.line, lineNum);
      }
      return;
    }

    const opens = (trimmed.match(/\{/g) || []).length;
    const closes = (trimmed.match(/\}/g) || []).length;
    if (pushedScope && opens > 0) {
      scopeStack.push({ ...pushedScope, startDepth: braceDepth });
    }
    braceDepth = Math.max(0, braceDepth + opens - closes);
    while (scopeStack.length > 0 && braceDepth <= scopeStack[scopeStack.length - 1].startDepth) {
      const closed = scopeStack.pop();
      closed.sym.endLine = Math.max(closed.sym.line, lineNum);
      closed.item.endLine = Math.max(closed.item.line, lineNum);
    }
  });

  while (scopeStack.length > 0) {
    const leftover = scopeStack.pop();
    leftover.sym.endLine = Math.max(leftover.sym.line, lines.length);
    leftover.item.endLine = Math.max(leftover.item.line, lines.length);
  }

  return {
    path: relativePath,
    symbols,
    definitions,
    references,
    calls,
    inheritance,
    imports,
    exports,
    outline,
  };
}

/**
 * Universal entrypoint to extract AST structure, symbols, outline, and calls for any source file.
 */
function parseAstEvidence(relativePath, content) {
  const ext = (relativePath.split('.').pop() || '').toLowerCase();
  if (['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs'].includes(ext)) {
    try {
      return parseTypeScriptAst(relativePath, content);
    } catch {
      return parseGeneralAst(relativePath, content);
    }
  }
  if (ext === 'py') {
    return parsePythonAst(relativePath, content);
  }
  return parseGeneralAst(relativePath, content);
}

module.exports = {
  parseTypeScriptAst,
  parsePythonAst,
  parseGeneralAst,
  parseAstEvidence,
};
