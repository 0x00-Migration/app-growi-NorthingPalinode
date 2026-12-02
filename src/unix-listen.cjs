const { Server } = require('node:http');

const listen = Server.prototype.listen;
Server.prototype.listen = function (port, ...args) {
  if ((typeof port !== 'number' && typeof port !== 'string') || String(port) !== process.env.PORT) {
    return listen.call(this, port, ...args);
  }
  const callback = args.at(-1);
  return listen.call(this, { path: process.env.DOPAME_GROWI_SOCKET }, ...(
    typeof callback === 'function' ? [callback] : []
  ));
};
