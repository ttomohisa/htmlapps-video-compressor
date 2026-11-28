const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { appendFileSync, readFileSync, readdirSync } = require('node:fs');
const { join } = require('node:path');

function versionParts(value) {
  if (typeof value !== 'string' || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(value)) {
    throw new Error('Expected a major.minor.patch version in app.config.json');
  }
  return value.split('.').map(BigInt);
}

function releasePlan(before, after) {
  const oldVersion = versionParts(before);
  const newVersion = versionParts(after);
  for (let i = 0; i < oldVersion.length; i++) {
    if (oldVersion[i] < newVersion[i]) return true;
    if (oldVersion[i] > newVersion[i]) throw new Error('App version decreased from ' + before + ' to ' + after);
  }
  return false;
}

function readDownloads(directory, prefix) {
  const names = ['.html', '.self-extract.html', '.mt.html', '.mt.self-extract.html', '.zip'].map(ext => prefix + ext);
  const sums = 'SHA256SUMS.txt';
  const files = readdirSync(directory).sort();
  if (files.join('\n') !== [...names, sums].sort().join('\n')) throw new Error('Unexpected release asset set');

  const downloads = new Map();
  for (const name of [...names, sums]) {
    const data = readFileSync(join(directory, name));
    if (!data.length) throw new Error('Empty release asset ' + name);
    downloads.set(name, { data, digest: 'sha256:' + createHash('sha256').update(data).digest('hex') });
  }
  const expected = names.map(name => downloads.get(name).digest.slice(7) + '  ' + name).sort();
  const manifest = downloads.get(sums).data.toString('utf8').trimEnd().split(/\r?\n/).sort();
  if (manifest.join('\n') !== expected.join('\n')) throw new Error('SHA256SUMS.txt checksum mismatch');
  return downloads;
}

async function tagCommit(git, repository, tag) {
  let object;
  try {
    object = (await git.getRef({ ...repository, ref: 'tags/' + tag })).data.object;
  } catch (error) {
    if (error.status === 404) return null;
    throw error;
  }
  while (object.type === 'tag') {
    object = (await git.getTag({ ...repository, tag_sha: object.sha })).data.object;
  }
  if (object.type !== 'commit') throw new Error('Tag does not identify a commit: ' + tag);
  return object.sha;
}

async function publish(github, context, version, directory) {
  const { sha, repo: repository } = context;
  if (context.eventName !== 'push' || context.ref !== 'refs/heads/main' || !/^[0-9a-f]{40}$/.test(sha)) {
    throw new Error('Publication requires a main push with an exact commit SHA');
  }
  versionParts(version);
  const tag = 'v' + version;
  const downloads = readDownloads(directory, repository.repo + '-' + tag);
  const { repos, git } = github.rest;
  // listReleases includes drafts when authenticated with contents:write.
  const releases = (await github.paginate(repos.listReleases, { ...repository, per_page: 100 }))
    .filter(item => item.tag_name === tag);
  if (releases.length > 1) throw new Error('Ambiguous releases for ' + tag);
  let release = releases[0];
  const marker = '<!-- auto-release ' + tag + ' ' + sha + ' -->';
  function assertOwnedDraft(current) {
    // GitHub ignores target_commitish when the tag already exists. The
    // dereferenced tag identifies the commit and this marker identifies our draft.
    if (!current.draft || current.tag_name !== tag || !current.body?.includes(marker)) {
      throw new Error('Expected the automatic draft for ' + tag + ' at ' + sha);
    }
    if (current.assets.some(asset => !downloads.has(asset.name))) throw new Error('Unexpected asset in draft ' + tag);
  }
  const target = await tagCommit(git, repository, tag);
  if (target !== null && target !== sha) throw new Error('Existing tag points to a different commit: ' + tag);
  if (release && !release.draft) {
    const assets = release.assets;
    if (target !== sha || assets.length !== downloads.size ||
        ![...downloads.keys()].every(name => assets.some(a => a.name === name && a.state === 'uploaded' && a.size > 0 && /^sha256:[\da-f]{64}$/.test(a.digest)))) {
      throw new Error('Published release has an unexpected tag or incomplete assets: ' + tag);
    }
    console.log('Already published ' + tag + ' at ' + sha);
    return;
  }
  if (release) assertOwnedDraft(release);
  if (!target) await git.createRef({ ...repository, ref: 'refs/tags/' + tag, sha });
  if (!release) {
    const url = 'https://github.com/' + repository.owner + '/' + repository.repo + '/blob/' + tag;
    release = (await repos.createRelease({
      ...repository, tag_name: tag, target_commitish: sha, name: tag, draft: true,
      body: [
        'Download the standard HTML to open the compressor locally. The smaller self-extracting HTML restores the same app.',
        'The .mt editions require HTTP(S) with cross-origin isolation. The ZIP includes all four editions, manifests and licenses.',
        '[Changes](' + url + '/CHANGELOG.md) · [English guide](' + url + '/README.md) · [日本語](' + url + '/README.ja.md)',
        marker,
      ].join('\n\n'),
    })).data;
  }
  const releaseParams = { ...repository, release_id: release.id };
  async function currentDraft() {
    const current = (await repos.getRelease(releaseParams)).data;
    assertOwnedDraft(current);
    return current;
  }
  function matches(asset, file) {
    return asset?.state === 'uploaded' && asset.size === file.data.length && asset.digest === file.digest;
  }
  for (const [name, file] of downloads) {
    const previous = (await currentDraft()).assets.find(asset => asset.name === name);
    if (matches(previous, file)) continue;
    if (previous) {
      // A full workflow rerun can produce new build timestamps.
      await repos.deleteReleaseAsset({ ...repository, asset_id: previous.id });
      await currentDraft();
    }
    await repos.uploadReleaseAsset({ ...releaseParams, name, data: file.data });
  }
  const draft = await currentDraft();
  if (![...downloads].every(([name, file]) => matches(draft.assets.find(a => a.name === name), file))) {
    throw new Error('Draft assets failed SHA-256 verification');
  }
  if (await tagCommit(git, repository, tag) !== sha) throw new Error('Tag changed during upload: ' + tag);
  await repos.updateRelease({ ...releaseParams, draft: false, make_latest: 'legacy' });
  console.log('Published ' + tag + ' at ' + sha);
}

if (require.main === module) {
  const { version } = JSON.parse(readFileSync('app.config.json', 'utf8'));
  versionParts(version);
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
  const pullRequest = process.env.GITHUB_EVENT_NAME === 'pull_request';
  const base = pullRequest ? event.pull_request.base.sha : event.before;
  if (!/^[a-f0-9]{40}$/.test(base) || (!pullRequest && event.after !== process.env.GITHUB_SHA)) {
    throw new Error('Invalid comparison range');
  }
  const previous = execFileSync('git', ['show', base + ':app.config.json'], { encoding: 'utf8' });
  const bumped = releasePlan(JSON.parse(previous).version, version);
  const build = pullRequest || bumped;
  appendFileSync(process.env.GITHUB_OUTPUT, 'version=' + version + '\nbuild=' + build + '\n');
}

module.exports = { releasePlan, publish };
