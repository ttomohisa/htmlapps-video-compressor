const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { mkdtempSync, readFileSync, writeFileSync, rmSync } = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { releasePlan, publish } = require('../scripts/publish-release.cjs');

const sha = '1'.repeat(40);
const other = '2'.repeat(40);
const version = '1.4.0';
const tag = 'v' + version;
const repo = 'htmlapps-video-compressor';
const context = { repo: { owner: 'example', repo }, sha, ref: 'refs/heads/main', eventName: 'push' };
const sum = data => createHash('sha256').update(data).digest('hex');

function packageFixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'compressor-release-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const lines = ['.html', '.self-extract.html', '.mt.html', '.mt.self-extract.html', '.zip'].map(ext => {
    const name = repo + '-' + tag + ext;
    writeFileSync(join(dir, name), name);
    return sum(name) + '  ' + name + '\n';
  });
  writeFileSync(join(dir, 'SHA256SUMS.txt'), lines.sort().join(''));
  return dir;
}

function githubFixture() {
  const state = { ref: null, release: null, writes: [], failAt: null, id: 0 };
  const missing = () => { throw Object.assign(new Error('missing'), { status: 404 }); };
  const data = value => ({ data: structuredClone(value) });
  const git = {
    getRef: async () => state.ref ? data({ object: state.ref }) : missing(),
    getTag: async () => data({ object: { type: 'commit', sha } }),
    createRef: async args => {
      assert.equal(args.ref, 'refs/tags/' + tag);
      assert.equal(args.sha, sha);
      assert.equal(state.ref, null);
      state.writes.push('tag');
      state.ref = { type: 'commit', sha };
    },
  };
  const repos = {
    listReleases: async () => data(state.release ? [state.release] : []),
    createRelease: async args => {
      assert.equal(args.draft, true);
      assert.equal(args.target_commitish, sha);
      state.writes.push('draft');
      state.release = { ...args, target_commitish: 'main', id: 12, assets: [] };
      return data(state.release);
    },
    getRelease: async () => data(state.release),
    uploadReleaseAsset: async ({ name, data: bytes }) => {
      assert.equal(state.release.draft, true);
      if (name === state.failAt) throw new Error('upload interrupted');
      state.writes.push('upload ' + name);
      state.release.assets.push({ id: ++state.id, name, size: bytes.length, state: 'uploaded', digest: 'sha256:' + sum(bytes) });
    },
    deleteReleaseAsset: async ({ asset_id }) => {
      assert.equal(state.release.draft, true);
      state.writes.push('delete ' + asset_id);
      state.release.assets = state.release.assets.filter(item => item.id !== asset_id);
    },
    updateRelease: async ({ draft, make_latest }) => {
      assert.equal(draft, false);
      assert.equal(make_latest, 'legacy');
      assert.equal(state.release.assets.length, 6);
      state.writes.push('publish');
      state.release.draft = draft;
      return data(state.release);
    },
  };
  const github = { rest: { git, repos }, paginate: async (fn, args) => (await fn(args)).data };
  return { state, github };
}

test('compares the version for the full push and validates version syntax', () => {
  assert.equal(releasePlan('1.4.0', '1.4.0'), false);
  assert.equal(releasePlan('1.3.7', '1.4.0'), true);
  assert.throws(() => releasePlan('1.4.0', '1.3.7'));
  assert.throws(() => releasePlan('1.4.0', '1.04.1'));
});

test('workflow entry point skips a same-version push and packages a version bump or relevant PR', t => {
  const dir = mkdtempSync(join(tmpdir(), 'compressor-plan-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const gitRead = (...args) => execFileSync('git', args, { encoding: 'utf8', cwd: __dirname }).trim();
  const before = gitRead('rev-parse', 'HEAD');
  const baseVersion = JSON.parse(gitRead('show', 'HEAD:app.config.json')).version;
  const env = {
    ...process.env,
    GIT_DIR: gitRead('rev-parse', '--absolute-git-dir'),
    GITHUB_SHA: sha,
    GITHUB_OUTPUT: join(dir, 'output'),
    GITHUB_EVENT_PATH: join(dir, 'event.json'),
  };
  function plan(eventName, event, appVersion) {
    writeFileSync(join(dir, 'app.config.json'), JSON.stringify({ version: appVersion }));
    writeFileSync(env.GITHUB_EVENT_PATH, JSON.stringify(event));
    writeFileSync(env.GITHUB_OUTPUT, '');
    execFileSync(process.execPath, [require.resolve('../scripts/publish-release.cjs')], {
      cwd: dir, env: { ...env, GITHUB_EVENT_NAME: eventName }, stdio: 'pipe',
    });
    return readFileSync(env.GITHUB_OUTPUT, 'utf8');
  }
  const bump = baseVersion.replace(/\d+$/, patch => String(BigInt(patch) + 1n));
  assert.match(plan('push', { before, after: sha }, baseVersion), /build=false/);
  assert.match(plan('push', { before, after: sha }, bump), /build=true/);
  assert.match(plan('pull_request', { pull_request: { base: { sha: before } } }, baseVersion), /build=true/);
  assert.throws(() => plan('push', { before, after: other }, bump), /Invalid comparison range/);
});

test('interrupted upload resumes the draft; a published rerun performs zero writes', async t => {
  const dir = packageFixture(t);
  const { github, state } = githubFixture();
  state.failAt = repo + '-' + tag + '.zip';
  await assert.rejects(publish(github, context, version, dir), /interrupted/);
  assert.equal(state.release.draft, true);
  assert.ok(state.release.assets.length > 0);
  const first = state.release.assets[0];
  state.failAt = null;
  await publish(github, context, version, dir);
  assert.equal(state.release.assets[0].id, first.id);
  assert.equal(state.writes.at(-1), 'publish');
  state.writes.length = 0;
  await publish(github, context, version, dir);
  assert.deepEqual(state.writes, []);
});

test('repairs a partial draft from an earlier build with different bytes', async t => {
  const dir = packageFixture(t);
  const { github, state } = githubFixture();
  state.failAt = repo + '-' + tag + '.zip';
  await assert.rejects(publish(github, context, version, dir));
  state.release.assets[0].digest = 'sha256:' + '0'.repeat(64);
  state.failAt = null;
  await publish(github, context, version, dir);
  assert.ok(state.writes.some(value => value.startsWith('delete ')));
  assert.equal(state.release.draft, false);
});

test('tag at another commit, foreign draft, incomplete publication and corrupt input fail closed', async t => {
  const dir = packageFixture(t);
  const { github, state } = githubFixture();
  state.ref = { type: 'commit', sha: other };
  await assert.rejects(publish(github, context, version, dir), /tag/i);
  state.ref = { type: 'tag', sha: other };
  state.release = { id: 99, tag_name: tag, target_commitish: sha, draft: true, body: 'handmade', assets: [] };
  await assert.rejects(publish(github, context, version, dir), /draft/i);
  state.release.draft = false;
  await assert.rejects(publish(github, context, version, dir), /published/i);
  assert.deepEqual(state.writes, []);
  state.release = null;
  state.ref = null;
  writeFileSync(join(dir, repo + '-' + tag + '.mt.html'), 'truncated');
  await assert.rejects(publish(github, context, version, dir), /checksum/i);
  assert.deepEqual(state.writes, []);
});

test('PR events and non-main pushes cannot publish', async t => {
  const dir = packageFixture(t);
  const { github, state } = githubFixture();
  for (const change of [{ eventName: 'pull_request' }, { ref: 'refs/heads/topic' }]) {
    await assert.rejects(publish(github, { ...context, ...change }, version, dir));
  }
  assert.deepEqual(state.writes, []);
});

test('a bad uploaded digest or a tag moved during upload leaves the release in draft', async t => {
  const dir = packageFixture(t);
  for (const failure of ['digest', 'tag']) {
    const { github, state } = githubFixture();
    const upload = github.rest.repos.uploadReleaseAsset;
    github.rest.repos.uploadReleaseAsset = async args => {
      await upload(args);
      if (args.name !== 'SHA256SUMS.txt') return;
      if (failure === 'digest') state.release.assets.at(-1).digest = 'sha256:' + '0'.repeat(64);
      if (failure === 'tag') state.ref.sha = other;
    };
    await assert.rejects(publish(github, context, version, dir), /verification|Tag changed/);
    assert.equal(state.release.draft, true);
    assert.ok(!state.writes.includes('publish'));
  }
});
