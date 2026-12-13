const { contextBridge, ipcRenderer, webUtils } = require('electron');

const PUSH = ['push:agents', 'push:msg', 'push:threads', 'push:terminal', 'push:brain', 'push:update', 'push:web', 'push:github', 'push:remote', 'push:termOut', 'push:termExit', 'push:termNew', 'push:expo', 'push:colab'];

contextBridge.exposeInMainWorld('hive', {
  call: (name, arg) => ipcRenderer.invoke(name, arg),
  // Real path of a file dropped on the window (File.path is gone in new Electron).
  pathFor: (file) => { try { return webUtils.getPathForFile(file); } catch { return ''; } },
  on: (channel, fn) => {
    if (!PUSH.includes(channel)) throw new Error('unknown channel ' + channel);
    ipcRenderer.on(channel, (_e, data) => fn(data));
  },
});
