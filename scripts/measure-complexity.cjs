const fs = require('node:fs')
const path = require('node:path')
const ts = require('@typescript/typescript6')

const root = path.resolve(__dirname, '..')
const files = []

function collect(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) collect(full)
    else if (/\.(ts|tsx)$/.test(entry.name) && !entry.name.endsWith('.d.ts')) {
      files.push(full)
    }
  }
}

collect(path.join(root, 'src'))
files.sort()

const decisions = new Set([
  ts.SyntaxKind.AmpersandAmpersandToken,
  ts.SyntaxKind.BarBarToken,
  ts.SyntaxKind.QuestionQuestionToken
])

function complexity(fn) {
  let cc = 1

  function walk(node) {
    if (node !== fn && ts.isFunctionLike(node)) return

    if (
      ts.isIfStatement(node) ||
      ts.isForStatement(node) ||
      ts.isForInStatement(node) ||
      ts.isForOfStatement(node) ||
      ts.isWhileStatement(node) ||
      ts.isDoStatement(node) ||
      ts.isCatchClause(node) ||
      ts.isConditionalExpression(node) ||
      ts.isCaseClause(node) ||
      (ts.isBinaryExpression(node) && decisions.has(node.operatorToken.kind))
    ) cc++

    ts.forEachChild(node, walk)
  }

  walk(fn)
  return cc
}

const results = []

for (const full of files) {
  const file = path.relative(root, full).replaceAll('\\', '/')
  const sf = ts.createSourceFile(
    file,
    fs.readFileSync(full, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  )

  if (sf.parseDiagnostics.length) {
    throw new Error(`Syntax errors in ${file}`)
  }

  function visit(node) {
    if (ts.isFunctionLike(node) && node.body) {
      const parent = node.parent
      const name = node.name?.getText(sf) ||
        (parent && ts.isVariableDeclaration(parent) ? parent.name.getText(sf) : null) ||
        ts.SyntaxKind[node.kind]

      results.push({
        file,
        line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
        name,
        cc: complexity(node)
      })
    }
    ts.forEachChild(node, visit)
  }

  visit(sf)
}

results.sort((a, b) => b.cc - a.cc || a.file.localeCompare(b.file) || a.line - b.line)

console.log('Analyzed files:', files.length)
console.log('Measured functions:', results.length)
console.log('Maximum CC:', Math.max(0, ...results.map(r => r.cc)))
console.log('Average CC:', results.length
  ? (results.reduce((sum, r) => sum + r.cc, 0) / results.length).toFixed(2)
  : 'N/A')
console.log('Functions with CC > 10:', results.filter(r => r.cc > 10).length)
console.table(results.slice(0, 10))
