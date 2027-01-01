// SPDX-License-Identifier: AGPL-3.0-only
import {realpathSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import type {InstallKind} from '@synauta/contracts';
export function installMethod(path:string):InstallKind {
  const normalized=path.replaceAll('\\','/');
  if(/\/Cellar\/synauta\//.test(normalized))return 'homebrew';
  if(/\/lib\/node_modules\/synauta\//.test(normalized))return 'npm';
  if(/\/packages\/runner\/(?:src|dist)\//.test(normalized))return 'source';
  return 'unknown';
}
export function currentInstallMethod():InstallKind {
  try{return installMethod(realpathSync(fileURLToPath(import.meta.url)));}catch{return 'unknown';}
}
export function currentInstallPrefix():string|null {
  try {
    const path=realpathSync(fileURLToPath(import.meta.url)).replaceAll('\\','/');
    if(installMethod(path)==='homebrew')return path.split('/Cellar/synauta/')[0]!;
    if(installMethod(path)==='npm')return path.split('/lib/node_modules/synauta/')[0]!;
    return null;
  }catch{return null;}
}
