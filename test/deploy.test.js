import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const directories = [];
afterEach(() => {
  for (const directory of directories.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});

// The receiver targets Ubuntu. CI runs this isolated harness with mocked services and database tools.
describe.skipIf(process.platform !== 'linux')('VPS deployment receiver', () => {
  const sha = 'a'.repeat(40);
  function setup(extraEnv = {}) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'gravitacia-deploy-'));
    directories.push(directory);
    const base = path.join(directory, 'app');
    const mocks = path.join(directory, 'bin');
    const source = path.join(directory, 'source');
    for (const relative of ['releases/previous', 'shared/uploads', 'backups']) fs.mkdirSync(path.join(base, relative), { recursive: true });
    fs.mkdirSync(mocks);
    fs.mkdirSync(path.join(source, 'public/js'), { recursive: true });
    fs.mkdirSync(path.join(source, 'public/uploads'));
    for (const file of ['server.js', 'package-lock.json', 'public/js/app.bundle.js', 'public/uploads/.gitkeep']) fs.writeFileSync(path.join(source, file), '');
    fs.symlinkSync(path.join(base, 'releases/previous'), path.join(base, 'current'));
    const envFile = path.join(directory, 'app.env');
    fs.writeFileSync(envFile, 'DATABASE_URL=postgres://test');
    const receiver = path.join(directory, 'receive.sh');
    fs.writeFileSync(receiver, fs.readFileSync('scripts/deploy/receive.sh', 'utf8')
      .replace('base=/srv/gravitacia', `base=${base}`)
      .replace('env_file=/etc/gravitacia/app.env', `env_file=${envFile}`)
      .replace('export PATH=/usr/bin:/bin', `export PATH=${mocks}:/usr/bin:/bin`));
    const commands = {
      node: 'if [[ $1 == -p ]]; then echo 22; elif [[ $1 == --env-file=* && $2 == server/migrate.js && $3 == up ]]; then printf "%s\\n" "$*" >> "$MOCK_BASE/migrations.log"; [[ ${FAIL_MIGRATION:-0} != 1 ]]; else touch "$2"; fi',
      npm: '[[ $* == "ci --omit=dev --ignore-scripts --no-audit --no-fund" ]]',
      sudo: 'printf "%s\\n" "$*" >> "$MOCK_BASE/service.log"',
      curl: '[[ ${FAIL_READY:-0} != 1 || ! -f "$MOCK_BASE/current/.release-sha" ]]',
      sleep: 'exit 0',
    };
    for (const [name, command] of Object.entries(commands)) fs.writeFileSync(path.join(mocks, name), '#!/bin/bash\n' + command + '\n', { mode: 0o755 });
    const packed = spawnSync('tar', ['-czf', '-', '-C', source, '.']);
    expect(packed.status).toBe(0);
    return {
      base,
      run: (command = `deploy ${sha}`, archive = packed.stdout) => spawnSync('bash', [receiver, command], {
        input: archive, encoding: 'utf8', env: { ...process.env, MOCK_BASE: base, ...extraEnv }, timeout: 5000,
      }),
    };
  }

  it('rejects commands other than deployment of a full SHA', () => {
    const fixture = setup();
    expect(fixture.run('id').status).toBe(2);
    expect(fs.readlinkSync(path.join(fixture.base, 'current'))).toContain('/previous');
  });

  it('rejects an invalid archive before stopping the current service', () => {
    const fixture = setup();
    expect(fixture.run(`deploy ${sha}`, Buffer.from('invalid')).status).not.toBe(0);
    expect(fs.existsSync(path.join(fixture.base, 'service.log'))).toBe(false);
  });

  it('backs up data and activates a ready release while preserving shared uploads', () => {
    const fixture = setup();
    const result = fixture.run();
    expect(result.status, result.stderr).toBe(0);
    expect(fs.readFileSync(path.join(fixture.base, 'current/.release-sha'), 'utf8').trim()).toBe(sha);
    expect(fs.readlinkSync(path.join(fixture.base, 'current/public/uploads'))).toBe(path.join(fixture.base, 'shared/uploads'));
    const backup = fs.readdirSync(path.join(fixture.base, 'backups'))[0];
    expect(fs.existsSync(path.join(fixture.base, 'backups', backup, 'database.dump'))).toBe(true);
    expect(fs.readFileSync(path.join(fixture.base, 'migrations.log'), 'utf8')).toContain('--env-file=');
  });

  it('keeps the previous release and restarts it when migrations fail', () => {
    const fixture = setup({ FAIL_MIGRATION: '1' });
    expect(fixture.run().status).not.toBe(0);
    expect(fs.readlinkSync(path.join(fixture.base, 'current'))).toContain('/previous');
    expect(fs.readFileSync(path.join(fixture.base, 'service.log'), 'utf8')).toContain('restart gravitacia.service');
  });

  it('restores the previous release when the new process fails readiness', () => {
    const fixture = setup({ FAIL_READY: '1' });
    const result = fixture.run();
    expect(result.status).not.toBe(0);
    expect(fs.readlinkSync(path.join(fixture.base, 'current'))).toContain('/previous');
    expect(result.stdout).toContain('Previous release restored.');
  });
});
