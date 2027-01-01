// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { mkdtemp, rm, writeFile, readFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterAll, expect, it } from 'vitest';
const roots: string[] = [];
afterAll(async () => { await Promise.all(roots.map(root => rm(root,{recursive:true,force:true}))); });
async function root() { const path=await mkdtemp(join(tmpdir(),'synauta-backup-test-'));roots.push(path);return path; }
it('restores valid flat attachment bytes without changing their checksum input', async () => {
  const dir=await root();const source=join(dir,'source');const output=join(dir,'output');await mkdir(source);await mkdir(output);
  const id='12345678-1234-1234-1234-123456789abc';await writeFile(join(source,id),'synthetic immutable bytes');
  expect(spawnSync('tar',['-czf',join(dir,'files.tar.gz'),'-C',source,'.'],{env:{...process.env,COPYFILE_DISABLE:'1'}}).status).toBe(0);
  expect(spawnSync('python3',['scripts/ops/restore-files.py',join(dir,'files.tar.gz'),output]).status).toBe(0);
  expect(await readFile(join(output,id),'utf8')).toBe('synthetic immutable bytes');
  expect(spawnSync('python3',['scripts/ops/restore-files.py',join(dir,'files.tar.gz'),output]).status).toBe(1);
});
it.each(['traversal','symlink','hardlink','duplicate','oversize'])('rejects %s archives before extracting any file', async kind => {
  const dir=await root();const output=join(dir,'output');await mkdir(output);
  const script=`import io,sys,tarfile\nkind=sys.argv[2]\nwith tarfile.open(sys.argv[1],'w:gz') as a:\n t=tarfile.TarInfo('../escape' if kind=='traversal' else '12345678-1234-1234-1234-123456789abc')\n t.size=21*1024*1024 if kind=='oversize' else 0\n if kind in ('symlink','hardlink'):\n  t.type=tarfile.SYMTYPE if kind=='symlink' else tarfile.LNKTYPE\n  t.linkname='../../escape'\n a.addfile(t,io.BytesIO(bytes(t.size)))\n if kind=='duplicate':a.addfile(t)\n`;
  expect(spawnSync('python3',['-c',script,join(dir,'bad.tar.gz'),kind]).status).toBe(0);
  expect(spawnSync('python3',['scripts/ops/restore-files.py',join(dir,'bad.tar.gz'),output]).status).toBe(1);
});
