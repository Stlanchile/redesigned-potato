// Report directly from the isolated preload without exposing IPC to the page.
require('electron').ipcRenderer.send('roadwatch-sandbox', process.sandboxed === true);
