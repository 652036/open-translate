import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { access, mkdir, readFile, writeFile } from 'node:fs/promises'
import { unzipSync } from 'fflate'

// Export only tracked main history. Never package ignored files, other branches or Git credentials.
const git = (...args) =>
  execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const { name, version } = JSON.parse(await readFile('package.json', 'utf8'))
const prefix = name + '-' + version
assert.equal(name, 'open-translate')
assert.match(version, /^\d+\.\d+\.\d+$/)
assert.equal(git('branch', '--show-current'), 'main', 'Check out main')
assert.equal(git('status', '--porcelain'), '', 'Commit all intended source changes first')
const sha = git('rev-parse', 'HEAD')
const dir = 'artifacts/'
const packaged = [
  prefix + '-chromium.zip',
  prefix + '-firefox.zip',
  prefix + '.user.js',
  prefix + '-userscript.zip',
]
let missing = false
for (const file of packaged) {
  try {
    await access(dir + file)
  } catch {
    missing = true
    break
  }
}
if (missing) {
  execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', 'package'], {
    stdio: 'inherit',
  })
}
await mkdir(dir, { recursive: true })
const bundle = prefix + '.bundle',
  source = prefix + '-source.zip'
git('bundle', 'create', dir + bundle, 'HEAD', 'refs/heads/main')
git('bundle', 'verify', dir + bundle)
assert.ok(
  git('bundle', 'list-heads', dir + bundle)
    .split('\n')
    .includes(sha + ' refs/heads/main'),
)
git('archive', '--format=zip', '--prefix=' + name + '/', '--output=' + dir + source, sha)
const contents = unzipSync(await readFile(dir + source))
const tracked = git('ls-tree', '-r', '-z', '--name-only', sha).split('\0').filter(Boolean)
const files = Object.keys(contents).filter((n) => !n.endsWith('/'))
assert.deepEqual(files.sort(), tracked.map((n) => name + '/' + n).sort())
for (const f of tracked) assert.deepEqual(Buffer.from(contents[name + '/' + f]), await readFile(f), f)
assert.deepEqual(
  await readFile(dir + prefix + '.user.js'),
  await readFile('userscript/open-translate.user.js'),
)
const list = [
  prefix + '-chromium.zip',
  prefix + '-firefox.zip',
  prefix + '.user.js',
  prefix + '-userscript.zip',
  source,
  bundle,
]
const sums = []
for (const file of list) {
  const bytes = await readFile(dir + file)
  sums.push(createHash('sha256').update(bytes).digest('hex') + '  ' + file)
  console.log(file, bytes.length + ' bytes')
}
await writeFile(dir + 'SHA256SUMS', sums.join('\n') + '\n')
console.log('Verified ' + files.length + ' source files from ' + sha)
