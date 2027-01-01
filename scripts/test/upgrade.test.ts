// SPDX-License-Identifier: AGPL-3.0-only
import {it,expect} from 'vitest';
import {upgradePlan,serviceId,serviceContents} from '../../packages/cli/src/upgrade.js';
it('uses fixed package-manager argument vectors and refuses unknown/source installs',()=>{
  expect(upgradePlan('npm')).toMatchObject({file:'npm',args:['install','-g','synauta@latest']});
  expect(upgradePlan('homebrew')).toMatchObject({file:'brew',args:['upgrade','synauta/tap/synauta']});
  expect(upgradePlan('unknown')).toBeNull();expect(upgradePlan('source')).toBeNull();
});
it('quotes user service arguments without shell execution or systemd expansion',()=>{
  const config='/tmp/My "Agents"/a%f$HOME&.json';
  const service={id:serviceId(config),config,state:'/tmp/fixture',unit:'/tmp/unit',platform:'darwin' as const,cli:'/tmp/bin/synauta',method:'npm' as const,unitHash:'',updateCheck:'0',updateCache:'/tmp/cache%name$literal'};
  const plist=serviceContents(service,'/tmp/node','/tmp/bin:/usr/bin');
  expect(plist).toContain('&quot;Agents&quot;');expect(plist).toContain('$HOME&amp;.json');
  expect(plist).toContain('<key>SYNAUTA_UPDATE_CHECK</key><string>0</string>');
  const linux=serviceContents({...service,platform:'linux'},'/tmp/node','/tmp/%tools:/usr/bin');
  expect(linux).toContain('a%%f$$HOME&.json');expect(linux).toContain('PATH=/tmp/%%tools:/usr/bin');expect(linux).not.toContain('sh -c');
  expect(linux).toContain('Environment="SYNAUTA_UPDATE_CHECK=0"');
  expect(linux).toContain('Environment="SYNAUTA_UPDATE_CACHE_DIR=/tmp/cache%%name$literal"');
});
