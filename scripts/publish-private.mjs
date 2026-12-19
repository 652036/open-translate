/**
 * Run from a clean clone of the Git bundle with a user-authorized GitHub CLI.
 * The only permitted destination is the authenticated user's private open-translate repository.
 */
import { spawnSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

function run(program, args) {
  const result = spawnSync(program, args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, GH_PROMPT_DISABLED: '1', GIT_TERMINAL_PROMPT: '0' },
  })
  if (result.error) throw result.error
  if (result.status !== 0) {
    const error = new Error(result.stderr.trim() || program + ' failed')
    // Only an explicit 404 from a repository GET can lead to a create request.
    try {
      error.apiStatus = JSON.parse(result.stdout).status
    } catch {
      /* Non-JSON error. */
    }
    throw error
  }
  return result.stdout.trim()
}

export function publishPrivate(owner, invoke = run) {
  if (!owner || !/^[a-z\d][a-z\d-]{0,38}$/i.test(owner))
    throw new Error('Usage: node scripts/publish-private.mjs YOUR_GITHUB_LOGIN')
  const git = (...args) => invoke('git', args)
  const api = (...args) => JSON.parse(invoke('gh', ['api', '--hostname', 'github.com', ...args]))
  const authenticated = api('user')
  if (authenticated.login !== owner || !Number.isSafeInteger(authenticated.id))
    throw new Error('Unexpected GitHub account')
  if (git('branch', '--show-current') !== 'main') throw new Error('Check out main first')
  if (git('status', '--porcelain')) throw new Error('Working tree is not clean')
  if (JSON.parse(git('show', 'HEAD:package.json')).name !== 'open-translate')
    throw new Error('Wrong project')
  const sha = git('rev-parse', 'HEAD')
  if (!/^[a-f0-9]{40}$/.test(sha)) throw new Error('Invalid local revision')
  const repo = owner + '/open-translate'
  const url = 'https://github.com/' + repo + '.git'
  if (git('ls-remote', '--get-url', url) !== url) throw new Error('Git rewrites the repository URL')
  const verify = (info) => {
    if (
      info?.full_name !== repo ||
      info?.owner?.id !== authenticated.id ||
      info?.owner?.login !== owner ||
      info?.private !== true ||
      info?.visibility !== 'private' ||
      info?.archived ||
      info?.disabled
    )
      throw new Error('Refusing to push. Expected a private writable repository owned by ' + owner)
    if (info.permissions && info.permissions.push !== true) throw new Error('Missing push permission')
    return info
  }
  const get = () => api('repos/' + repo)
  let info
  try {
    info = get()
  } catch (error) {
    if (String(error.apiStatus) !== '404') throw error
    verify(
      api(
        '-X',
        'POST',
        'user/repos',
        '-f',
        'name=open-translate',
        '-F',
        'private=true',
        '-F',
        'auto_init=false',
        '-f',
        'description=Open Translate · 开源双语翻译浏览器扩展',
      ),
    )
    info = get()
  }
  verify(info)
  const authedGit = (...args) =>
    git(
      '-c',
      'credential.https://github.com.helper=',
      '-c',
      'credential.https://github.com.helper=!gh auth git-credential',
      ...args,
    )
  const refs = () => authedGit('ls-remote', '--refs', url)
  const expected = sha + '\trefs/heads/main'
  const current = refs()
  if (current && current !== expected)
    throw new Error('Remote has existing content. No changes were made to its refs.')
  if (!current) {
    verify(get())
    authedGit('push', '--no-follow-tags', url, sha + ':refs/heads/main')
  }
  if (refs() !== expected) throw new Error('Remote commit verification failed')
  verify(get())
  return 'Verified private https://github.com/' + repo + ' @ ' + sha
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (realpathSync('.') !== realpathSync(fileURLToPath(new URL('../', import.meta.url))))
      throw new Error('Run from the project root')
    console.log(publishPrivate(process.argv[2]))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
