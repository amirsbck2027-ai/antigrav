const { contextBridge, ipcRenderer } = require('electron');

const PUSH = ['push:agents', 'push:msg', 'push:threads', 'push:terminal', 'push:brain', 'push:update'];

contextBridge.exposeInMainWorld('hive', {
  call: (name, arg) => ipcRenderer.invoke(name, arg),
  on: (channel, fn) => {
    if (!PUSH.includes(channel)) throw new Error('unknown channel ' + channel);
    ipcRenderer.on(channel, (_e, data) => fn(data));
  },
});
