import test from 'node:test'
import assert from 'node:assert/strict'
import { publishPrivate } from '../../scripts/publish-private.mjs'

const name = 'reader'
const sha = '1234'.repeat(10)
const user = { login: name, id: 1 }
const good = {
  full_name: name + '/open-translate',
  owner: user,
  visibility: 'private',
  private: true,
  permissions: { push: true },
}
const destination = 'https://github.com/' + good.full_name + '.git'
const head = sha + '\trefs/heads/main'
function simulation({
  info = good,
  missing = false,
  refs = '',
  dirty = false,
  branch = 'main',
  denied = false,
  changeVisibility = false,
} = {}) {
  const log = { pushes: 0, creates: 0 }
  let checks = 0
  const call = (program, args) => {
    if (program === 'gh') {
      assert.deepEqual(args.slice(0, 3), ['api', '--hostname', 'github.com'])
      if (args[3] === 'user') return JSON.stringify(user)
      if (args[3] === '-X') {
        assert.equal(args[4], 'POST')
        assert.equal(args[5], 'user/repos')
        assert.ok(args.includes('private=true'))
        assert.ok(args.includes('auto_init=false'))
        assert.ok(args.includes('name=open-translate'))
        log.creates++
        missing = false
        return JSON.stringify(info)
      }
      assert.equal(args[3], 'repos/' + good.full_name)
      if (denied || missing)
        throw Object.assign(Error('API error'), { apiStatus: denied ? '403' : '404' })
      checks++
      if (changeVisibility && checks > 1)
        return JSON.stringify({ ...info, private: false, visibility: 'public' })
      return JSON.stringify(info)
    }
    assert.equal(program, 'git')
    if (args[0] === 'branch') return branch
    if (args[0] === 'status') return dirty ? ' M changed' : ''
    if (args[0] === 'show') return JSON.stringify({ name: 'open-translate' })
    if (args[0] === 'rev-parse') return sha
    if (args.includes('ls-remote')) {
      assert.equal(args.at(-1), destination)
      return args.includes('--get-url') ? destination : refs
    }
    if (args.includes('push')) {
      assert.deepEqual(args.slice(-4), [
        'push',
        '--no-follow-tags',
        destination,
        sha + ':refs/heads/main',
      ])
      log.pushes++
      refs = head
      return ''
    }
    throw new Error('Unexpected command ' + args.join(' '))
  }
  return { log, call }
}
test('a missing private repository can be created and the push is verified and idempotent', () => {
  const { log, call } = simulation({ missing: true })
  assert.ok(publishPrivate(name, call).endsWith(sha))
  assert.ok(publishPrivate(name, call).endsWith(sha))
  assert.deepEqual(log, { creates: 1, pushes: 1 })
})
test('an existing private empty repository needs no create request', () => {
  const { log, call } = simulation()
  publishPrivate(name, call)
  assert.deepEqual(log, { creates: 0, pushes: 1 })
})
test('no changes for a different user, a 403, an unverified repository, a dirty tree or a populated remote', () => {
  for (const options of [
    { owner: 'stranger' },
    { denied: true },
    { info: { ...good, private: false } },
    { info: { ...good, visibility: 'public' } },
    { info: { ...good, owner: { login: name, id: 2 } } },
    { info: { ...good, permissions: { push: false } } },
    { info: { ...good, archived: true } },
    { branch: 'other' },
    { dirty: true },
    { changeVisibility: true },
    { refs: head.replace(sha, '0'.repeat(40)) },
    { refs: head + '\n' + sha + '\trefs/tags/v2' },
  ]) {
    const { call, log } = simulation(options)
    assert.throws(() => publishPrivate(options.owner ?? name, call))
    assert.deepEqual(log, { creates: 0, pushes: 0 })
  }
})
