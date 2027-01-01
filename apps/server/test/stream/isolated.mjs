// SPDX-License-Identifier: AGPL-3.0-only
// Dedicated test process. Only relay key material and digest pairs enter.
import {relay} from '../../dist/control/relay.js';
let listener, release;
process.on('message', message => {
  if (message.start) {
    const {key,cert,origin,port} = message.start;
    listener = relay({key,cert},origin,'127.0.0.1:'+port);
    listener.server.listen(port,'127.0.0.1',()=>process.send('ready'));
  } else if (message.stop) {
    release();
  } else {
    release = listener.provision(message.viewer,message.connector);
    process.send('issued');
  }
});
process.on('disconnect',()=>process.exit());
