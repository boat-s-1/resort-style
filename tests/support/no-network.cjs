// Test-only fail-closed network guard. No external HTTP or socket is allowed.
globalThis.fetch = async () => { throw new Error('External fetch disabled in local tests'); };
const net=require('node:net');
net.Socket.prototype.connect=function(){throw new Error('Network disabled in local tests')};
