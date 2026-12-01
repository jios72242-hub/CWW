import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const REPO_DIR = 'C:/Users/36782/CWW';
const OWNER = 'jios72242-hub';
const REPO = 'CWW';
const BASE_LOCAL = '47d3361';
const TOKEN = process.env.GITHUB_TOKEN || '';
const DRY = process.env.DRY_RUN === '1';
const API = `https://api.github.com/repos/${OWNER}/${REPO}`;

function git(args) {
  return execFileSync('git', ['-C', REPO_DIR, ...args], {
    maxBuffer: 64 * 1024 * 1024
  });
}
function gitText(args) {
  return git(args).toString('utf8');
}
function fileAt(rev, path) {
  return git(['show', `${rev}:${path}`]);
}
function shaAt(rev, path) {
  return gitText(['rev-parse', `${rev}:${path}`]).trim();
}
function normalize(text) {
  return text.replace(/\r\n/g, '\n');
}

async function api(path, init = {}) {
  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'CWW-Agent',
    ...(TOKEN ? { Authorization: `Bearer ${TOKEN}` } : {}),
    ...(init.headers || {})
  };
  const res = await fetch(`${API}${path}`, { ...init, headers });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`GitHub ${init.method || 'GET'} ${path} -> ${res.status}: ${body.slice(0, 300)}`);
  }
  return res.json();
}

function lcsMergePreserveCrlf(parent, local, remote) {
  const parentLines = normalize(parent).replace(/\n$/, '').split('\n');
  const localLines = normalize(local).replace(/\n$/, '').split('\n');
  const remoteLines = remote.replace(/\n$/, '').split('\n');
  if (remoteLines.length !== parentLines.length) {
    throw new Error(`CRLF line count mismatch ${remoteLines.length} vs ${parentLines.length}`);
  }
  const n = parentLines.length;
  const m = localLines.length;
  const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] =
        parentLines[i] === localLines[j]
          ? dp[i + 1][j + 1] + 1
          : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const out = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (parentLines[i] === localLines[j]) {
      out.push(remoteLines[i]);
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      i++;
    } else {
      out.push(`${localLines[j]}\r`);
      j++;
    }
  }
  while (j < m) {
    out.push(`${localLines[j]}\r`);
    j++;
  }
  const trailing = /\n$/.test(remote) || /\n$/.test(local) ? '\n' : '';
  const result = out.join('\n') + trailing;
  return { text: result, stats: { parentLines: n, localLines: m } };
}

async function main() {
  const ref = await api('/git/ref/heads/main');
  const headSha = ref.object.sha;
  const commit = await api(`/git/commits/${headSha}`);
  const tree = await api(`/git/trees/${commit.tree.sha}?recursive=1`);
  const remoteFiles = new Map(tree.tree.filter((e) => e.type === 'blob').map((e) => [e.path, e]));

  const nameStatus = gitText(['diff', '--name-status', BASE_LOCAL, 'HEAD'])
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [status, ...rest] = line.split('\t');
      return { status, path: rest.join('\t') };
    });

  console.log(`remote main ${headSha}, ${nameStatus.length} changed paths`);
  const changes = [];
  const conflicts = [];
  for (const { status, path } of nameStatus) {
    if (status === 'D') {
      changes.push({ path, content: Buffer.alloc(0), how: 'delete', deletion: true });
      continue;
    }
    const local = readFileSync(`${REPO_DIR}/${path}`);
    const remoteEntry = remoteFiles.get(path);
    if (status === 'A') {
      if (remoteEntry) {
        conflicts.push(`${path}: new locally but exists remotely`);
        continue;
      }
      changes.push({ path, content: local, how: 'new' });
      continue;
    }
    const parentSha = shaAt(BASE_LOCAL, path);
    if (remoteEntry && remoteEntry.sha === parentSha) {
      changes.push({ path, content: local, how: 'local' });
      continue;
    }
    if (!remoteEntry) {
      conflicts.push(`${path}: missing upstream`);
      continue;
    }
    const remoteBlob = await api(`/git/blobs/${remoteEntry.sha}`);
    const remote = Buffer.from(remoteBlob.content, remoteBlob.encoding).toString('utf8');
    const parent = fileAt(BASE_LOCAL, path).toString('utf8');
    if (normalize(remote) !== normalize(parent)) {
      conflicts.push(`${path}: upstream content changed in a way we cannot merge`);
      continue;
    }
    const merged = lcsMergePreserveCrlf(parent, local.toString('utf8'), remote);
    changes.push({ path, content: Buffer.from(merged.text, 'utf8'), how: 'crlf-merge' });
  }

  for (const c of changes) console.log(`${c.how.padEnd(10)} ${c.path} (${c.content.length}b)`);
  for (const c of conflicts) console.log(`CONFLICT   ${c}`);
  if (conflicts.length > 0) {
    console.log(`\n${conflicts.length} conflicts; aborting.`);
    process.exitCode = 2;
    return;
  }
  if (DRY) {
    console.log(`\nDry run OK: ${changes.length} files ready.`);
    return;
  }
  if (!TOKEN) {
    console.log('\nGITHUB_TOKEN is required to publish.');
    process.exitCode = 3;
    return;
  }

  const blobs = [];
  for (const c of changes) {
    if (c.deletion) {
      blobs.push({ path: c.path, mode: '100644', type: 'blob', sha: null });
      continue;
    }
    const blob = await api('/git/blobs', {
      method: 'POST',
      body: JSON.stringify({ content: c.content.toString('base64'), encoding: 'base64' })
    });
    blobs.push({ path: c.path, mode: '100644', type: 'blob', sha: blob.sha });
  }
  const newTree = await api('/git/trees', {
    method: 'POST',
    body: JSON.stringify({ base_tree: commit.tree.sha, tree: blobs })
  });
  const newCommit = await api('/git/commits', {
    method: 'POST',
    body: JSON.stringify({
      message:
        'feat: entity camp, dormitory and captive labour\n\n' +
        '- blue two-storey camp entity with collision, HP and construction\n' +
        '- dormitory replaces old camp model and sets captive housing capacity\n' +
        '- captives have gender, stamina, intelligence, specialties and diseases\n' +
        '- bulk captive feed / abandon / salvage UI with extraction risk\n' +
        '- salvage death chance, medical treatment and auto dorm rest\n' +
        '- worker choice and construction time for placed buildings\n' +
        '- generators capped at three powered links\n' +
        '- fixed filter drum and pedal wheel spin axes\n' +
        '- deck destruction removes wall/barricade collisions with the plate',
      tree: newTree.sha,
      parents: [headSha]
    })
  });
  await api('/git/refs/heads/main', {
    method: 'PATCH',
    body: JSON.stringify({ sha: newCommit.sha, force: false })
  });
  console.log(`\nPublished ${newCommit.sha}`);
  console.log(`https://github.com/${OWNER}/${REPO}/commit/${newCommit.sha}`);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exitCode = 1;
});


