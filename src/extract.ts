import type * as TS from "typescript";
import type { FunctionKind } from "./types.js";
import type { TypeScript } from "./typescript.js";

/** Maps token strings to small integers, shared by every function in one run. */
export class TokenDictionary {
  private readonly ids = new Map<string, number>();
  id(token: string): number {
    let id = this.ids.get(token);
    if (id === undefined) {
      id = this.ids.size + 1;
      this.ids.set(token, id);
    }
    return id;
  }
}

export interface ExtractedFunction {
  name: string;
  /** Name plus an occurrence counter, used to pair a function with its pre-change version. */
  key: string;
  kind: FunctionKind;
  line: number;
  endLine: number;
  start: number;
  end: number;
  /** Names kept, types/comments/semicolons dropped. */
  raw: Int32Array;
  /** Local names and parameters replaced by positional placeholders. */
  norm: Int32Array;
  /** As `norm`, with string, number, regexp and template literals abstracted. */
  abs: Int32Array;
}

type FunctionLike =
  | TS.FunctionDeclaration
  | TS.MethodDeclaration
  | TS.AccessorDeclaration
  | TS.ArrowFunction
  | TS.FunctionExpression;

const PLACEHOLDER = "\u0001";

function scriptKind(ts: TypeScript, path: string): TS.ScriptKind {
  const lower = path.toLowerCase();
  if (lower.endsWith(".tsx")) return ts.ScriptKind.TSX;
  if (lower.endsWith(".jsx")) return ts.ScriptKind.JSX;
  if (/\.[cm]?js$/.test(lower)) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

function propertyNameText(ts: TypeScript, name: TS.PropertyName | TS.BindingName | undefined, sf: TS.SourceFile): string | undefined {
  if (!name) return undefined;
  if (ts.isIdentifier(name) || ts.isPrivateIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) return name.text;
  if (ts.isComputedPropertyName(name)) return `[${name.expression.getText(sf)}]`;
  return undefined;
}

/** Skips parentheses and type-only wrappers around an expression, upwards. */
function holderOf(ts: TypeScript, node: TS.Node): TS.Node {
  let current = node;
  while (
    current.parent &&
    (ts.isParenthesizedExpression(current.parent) ||
      ts.isAsExpression(current.parent) ||
      (ts.isSatisfiesExpression?.(current.parent) ?? false) ||
      ts.isTypeAssertionExpression(current.parent) ||
      ts.isNonNullExpression(current.parent))
  ) {
    current = current.parent;
  }
  return current;
}

/** Name of the object literal or class that owns a method, when it has one. */
function ownerName(ts: TypeScript, container: TS.Node, sf: TS.SourceFile): string | undefined {
  if (ts.isClassDeclaration(container) || ts.isClassExpression(container)) {
    if (container.name) return container.name.text;
    if (ts.isClassExpression(container)) return ownerName(ts, holderOf(ts, container).parent, sf);
    return "default";
  }
  if (ts.isObjectLiteralExpression(container)) {
    const parent = holderOf(ts, container).parent;
    return parent ? ownerName(ts, parent, sf) : undefined;
  }
  if (ts.isVariableDeclaration(container) && ts.isIdentifier(container.name)) return container.name.text;
  if (ts.isPropertyAssignment(container)) return propertyNameText(ts, container.name, sf);
  if (ts.isExportAssignment(container)) return "default";
  if (ts.isBinaryExpression(container) && container.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
    return container.left.getText(sf);
  }
  return undefined;
}

interface Described {
  name: string;
  kind: FunctionKind;
  /** Node whose start is reported as the function's line. */
  anchor: TS.Node;
  /** Name the body may use to call itself (it gets a placeholder). */
  selfName?: string;
}

function describe(ts: TypeScript, node: TS.Node, sf: TS.SourceFile): Described | undefined {
  if (ts.isFunctionDeclaration(node)) {
    if (!node.body) return undefined; // overload signature or `declare function`
    return { name: node.name?.text ?? "default", kind: "function", anchor: node, selfName: node.name?.text };
  }
  if (ts.isMethodDeclaration(node) || ts.isGetAccessorDeclaration(node) || ts.isSetAccessorDeclaration(node)) {
    if (!node.body) return undefined; // abstract method or overload
    const prop = propertyNameText(ts, node.name, sf) ?? "method";
    const owner = ownerName(ts, node.parent, sf);
    return { name: owner ? `${owner}.${prop}` : prop, kind: "method", anchor: node };
  }
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
    const kind: FunctionKind = ts.isArrowFunction(node) ? "arrow" : "function";
    const holder = holderOf(ts, node);
    const parent = holder.parent;
    if (!parent) return undefined;
    if (ts.isVariableDeclaration(parent) && parent.initializer === holder && ts.isIdentifier(parent.name)) {
      const list = parent.parent;
      const statement = list?.parent;
      const anchor =
        ts.isVariableDeclarationList(list) && list.declarations.length === 1 && statement && ts.isVariableStatement(statement)
          ? statement
          : parent;
      return { name: parent.name.text, kind, anchor, selfName: parent.name.text };
    }
    if (ts.isPropertyAssignment(parent) && parent.initializer === holder) {
      const prop = propertyNameText(ts, parent.name, sf) ?? "property";
      const owner = ownerName(ts, parent.parent, sf);
      return { name: owner ? `${owner}.${prop}` : prop, kind, anchor: parent };
    }
    if (ts.isPropertyDeclaration(parent) && parent.initializer === holder) {
      const prop = propertyNameText(ts, parent.name, sf) ?? "property";
      const owner = ownerName(ts, parent.parent, sf);
      return { name: owner ? `${owner}.${prop}` : prop, kind: "method", anchor: parent };
    }
    if (ts.isExportAssignment(parent)) return { name: "default", kind, anchor: parent };
    if (ts.isBinaryExpression(parent) && parent.right === holder && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      const left = parent.left;
      const name = ts.isPropertyAccessExpression(left) && /^(module\.)?exports\./.test(left.getText(sf))
        ? left.name.text
        : left.getText(sf);
      const statement = ts.isExpressionStatement(parent.parent) ? parent.parent : parent;
      return { name, kind, anchor: statement };
    }
    return undefined; // anonymous callback: part of its enclosing function
  }
  return undefined;
}

function bindingNames(ts: TypeScript, name: TS.BindingName, into: Set<string>): void {
  if (ts.isIdentifier(name)) into.add(name.text);
  else {
    for (const element of name.elements) {
      if (ts.isBindingElement(element)) bindingNames(ts, element.name, into);
    }
  }
}

function collectLocals(ts: TypeScript, fn: FunctionLike, selfName: string | undefined): Set<string> {
  const locals = new Set<string>();
  if (selfName) locals.add(selfName);
  const visit = (node: TS.Node): void => {
    if (ts.isParameter(node) || ts.isVariableDeclaration(node) || ts.isBindingElement(node)) bindingNames(ts, node.name, locals);
    else if (
      (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isClassDeclaration(node) || ts.isClassExpression(node)) &&
      node.name
    ) {
      locals.add(node.name.text);
    }
    ts.forEachChild(node, visit);
  };
  for (const p of fn.parameters) visit(p);
  if (fn.body) visit(fn.body);
  return locals;
}

const TS_ONLY_MODIFIERS = new Set<number>();

interface Tokens {
  raw: string[];
  norm: string[];
  abs: string[];
}

function tokenize(ts: TypeScript, fn: FunctionLike, sf: TS.SourceFile, selfName: string | undefined): Tokens {
  if (TS_ONLY_MODIFIERS.size === 0) {
    for (const k of [
      ts.SyntaxKind.PublicKeyword,
      ts.SyntaxKind.PrivateKeyword,
      ts.SyntaxKind.ProtectedKeyword,
      ts.SyntaxKind.ReadonlyKeyword,
      ts.SyntaxKind.OverrideKeyword,
      ts.SyntaxKind.AbstractKeyword,
      ts.SyntaxKind.DeclareKeyword,
      ts.SyntaxKind.ExportKeyword,
      ts.SyntaxKind.DefaultKeyword,
    ]) {
      TS_ONLY_MODIFIERS.add(k);
    }
  }
  const SK = ts.SyntaxKind;
  const locals = collectLocals(ts, fn, selfName);
  const slots = new Map<string, number>();
  const out: Tokens = { raw: [], norm: [], abs: [] };

  const push = (raw: string, norm = raw, abs = norm) => {
    out.raw.push(raw);
    out.norm.push(norm);
    out.abs.push(abs);
  };
  const slot = (name: string) => {
    let n = slots.get(name);
    if (n === undefined) {
      n = slots.size + 1;
      slots.set(name, n);
    }
    return `${PLACEHOLDER}${n}`;
  };

  const isPropertyName = (id: TS.Node, parent: TS.Node | undefined): boolean => {
    if (!parent) return false;
    if (ts.isPropertyAccessExpression(parent)) return parent.name === id;
    if (
      ts.isPropertyAssignment(parent) ||
      ts.isMethodDeclaration(parent) ||
      ts.isPropertyDeclaration(parent) ||
      ts.isGetAccessorDeclaration(parent) ||
      ts.isSetAccessorDeclaration(parent) ||
      ts.isEnumMember(parent) ||
      ts.isJsxAttribute(parent)
    ) {
      return parent.name === id;
    }
    if (ts.isBindingElement(parent)) return parent.propertyName === id;
    if (ts.isQualifiedName(parent)) return parent.right === id;
    if (ts.isLabeledStatement(parent) || ts.isBreakOrContinueStatement(parent)) return true;
    return false;
  };

  const emitLeaf = (node: TS.Node): void => {
    const kind = node.kind;
    if (kind === SK.SemicolonToken) return;
    if (kind === SK.Identifier) {
      const text = (node as TS.Identifier).text;
      const parent = node.parent;
      const shorthand =
        !!parent &&
        (ts.isShorthandPropertyAssignment(parent) ||
          (ts.isBindingElement(parent) && !parent.propertyName && !parent.dotDotDotToken && ts.isObjectBindingPattern(parent.parent)));
      // `{ price }` is tokenised as `{ price: price }`, so it matches `{ price: p }` after renaming.
      if (shorthand) push(text), push(":");
      if (locals.has(text) && !isPropertyName(node, parent)) push(text, slot(text));
      else push(text);
      return;
    }
    if (kind === SK.StringLiteral || kind === SK.NoSubstitutionTemplateLiteral) {
      push(`s:${(node as TS.StringLiteral).text}`, undefined, "$s");
      return;
    }
    if (kind === SK.NumericLiteral || kind === SK.BigIntLiteral) {
      push(`n:${node.getText(sf).replace(/_/g, "")}`, undefined, "$n");
      return;
    }
    if (kind === SK.RegularExpressionLiteral) {
      push(`r:${node.getText(sf)}`, undefined, "$r");
      return;
    }
    if (kind === SK.TemplateHead || kind === SK.TemplateMiddle || kind === SK.TemplateTail) {
      push(`t${kind}:${(node as TS.TemplateLiteralLikeNode).text}`, undefined, `$t${kind}`);
      return;
    }
    if (kind === SK.JsxText || kind === SK.JsxTextAllWhiteSpaces) {
      const text = node.getText(sf).trim();
      if (text) push(`x:${text}`, undefined, "$x");
      return;
    }
    push(ts.tokenToString(kind) ?? node.getText(sf));
  };

  const isTypeList = (parent: TS.Node, list: TS.Node | undefined): boolean => {
    if (!list || list.kind !== SK.SyntaxList) return false;
    const p = parent as { typeArguments?: TS.NodeArray<TS.Node>; typeParameters?: TS.NodeArray<TS.Node> };
    for (const arr of [p.typeArguments, p.typeParameters]) {
      if (arr && arr.pos === list.pos && arr.end === list.end) return true;
    }
    return false;
  };

  const isTypePosition = (parent: TS.Node, child: TS.Node | undefined): boolean =>
    !!child && (parent as { type?: TS.Node }).type === child && ts.isTypeNode(child);

  /** `(value as Foo).x` is `value.x` in JavaScript: the parentheses only existed for the assertion. */
  const onlyWrapsTypeAssertion = (node: TS.Node): boolean => {
    if (!ts.isParenthesizedExpression(node)) return false;
    let inner: TS.Expression = node.expression;
    let wrapped = false;
    while (ts.isAsExpression(inner) || ts.isTypeAssertionExpression(inner) || (ts.isSatisfiesExpression?.(inner) ?? false) || ts.isNonNullExpression(inner)) {
      inner = (inner as TS.AsExpression).expression;
      wrapped = true;
    }
    return (
      wrapped &&
      (ts.isIdentifier(inner) ||
        ts.isPropertyAccessExpression(inner) ||
        ts.isElementAccessExpression(inner) ||
        ts.isCallExpression(inner) ||
        ts.isParenthesizedExpression(inner) ||
        inner.kind === SK.ThisKeyword ||
        ts.isLiteralExpression(inner))
    );
  };

  const walk = (node: TS.Node): void => walkKids(node, node.getChildren(sf));

  function walkKids(node: TS.Node, kids: readonly TS.Node[]): void {
    for (let i = 0; i < kids.length; i++) {
      const k = kids[i]!;
      const kind = k.kind;
      if (kind >= SK.FirstJSDocNode && kind <= SK.LastJSDocNode) continue;
      if (ts.isInterfaceDeclaration(k) || ts.isTypeAliasDeclaration(k)) continue;
      if (isTypePosition(node, k)) continue;
      if (kind === SK.ColonToken && isTypePosition(node, kids[i + 1])) continue;
      if ((kind === SK.AsKeyword || kind === SK.SatisfiesKeyword) && isTypePosition(node, kids[i + 1])) continue;
      if (isTypeList(node, k)) continue;
      if (kind === SK.LessThanToken && isTypeList(node, kids[i + 1])) continue;
      if (kind === SK.GreaterThanToken && isTypeList(node, kids[i - 1])) continue;
      if (ts.isTypeAssertionExpression(node) && k !== node.expression) continue;
      if (kind === SK.ExclamationToken && (ts.isNonNullExpression(node) || (node as { exclamationToken?: TS.Node }).exclamationToken === k)) continue;
      if (kind === SK.QuestionToken && (node as { questionToken?: TS.Node }).questionToken === k && !ts.isConditionalExpression(node)) continue;
      if (TS_ONLY_MODIFIERS.has(kind)) continue;
      if ((kind === SK.OpenParenToken || kind === SK.CloseParenToken) && onlyWrapsTypeAssertion(node)) continue;
      if (ts.isParameter(k) && ts.isIdentifier(k.name) && k.name.text === "this") {
        if (kids[i + 1]?.kind === SK.CommaToken) i++;
        continue;
      }
      // Trailing comma in a list
      if (kind === SK.CommaToken && node.kind === SK.SyntaxList && i === kids.length - 1) continue;
      if (kind !== SK.SyntaxList && k.getChildCount(sf) === 0) emitLeaf(k);
      else walk(k);
    }
  }

  // Header: async, generator, parameters. The function's own name is not part of its fingerprint.
  if (fn.modifiers?.some((m) => m.kind === SK.AsyncKeyword)) push("async");
  if (fn.asteriskToken) push("*");
  push("(");
  const params = fn.parameters.filter((p) => !(ts.isIdentifier(p.name) && p.name.text === "this"));
  params.forEach((p, i) => {
    if (i > 0) push(",");
    walk(p);
  });
  push(")");
  const body = fn.body;
  if (body && ts.isBlock(body)) walk(body);
  else if (body) {
    // `(x) => expr` is tokenised like `(x) => { return expr }`
    push("{");
    push("return");
    walkKids(fn, [ts.isParenthesizedExpression(body) ? body.expression : body]);
    push("}");
  }
  return out;
}

/** Parses one file and returns its named functions with their token streams. */
export function extractFunctions(ts: TypeScript, path: string, content: string, dict: TokenDictionary): ExtractedFunction[] {
  const sf = ts.createSourceFile(path, content, ts.ScriptTarget.Latest, true, scriptKind(ts, path));
  const result: ExtractedFunction[] = [];
  const seen = new Map<string, number>();
  const toIds = (tokens: string[]) => Int32Array.from(tokens, (t) => dict.id(t));

  const visit = (node: TS.Node): void => {
    const described = describe(ts, node, sf);
    if (described) {
      const fn = node as FunctionLike;
      const tokens = tokenize(ts, fn, sf, described.selfName);
      const count = seen.get(described.name) ?? 0;
      seen.set(described.name, count + 1);
      const start = described.anchor.getStart(sf);
      result.push({
        name: described.name,
        key: count === 0 ? described.name : `${described.name}#${count}`,
        kind: described.kind,
        line: sf.getLineAndCharacterOfPosition(start).line + 1,
        endLine: sf.getLineAndCharacterOfPosition(node.end).line + 1,
        start,
        end: node.end,
        raw: toIds(tokens.raw),
        norm: toIds(tokens.norm),
        abs: toIds(tokens.abs),
      });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return result;
}
