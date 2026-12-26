// A small Electron app with planted accessibility bugs (index.html), for the auditor's own tests.
// PRACTICE_URL opens another page in the window instead, which is how the self-test runs every
// practice page inside Electron.
const { app, BrowserWindow } = require("electron");
const { join } = require("node:path");

app.whenReady().then(() => {
  const window = new BrowserWindow({ width: 1100, height: 800, title: "Practice settings", webPreferences: { contextIsolation: true, sandbox: true } });
  if (process.env.PRACTICE_URL) window.loadURL(process.env.PRACTICE_URL);
  else window.loadFile(join(__dirname, "index.html"));
});
app.on("window-all-closed", () => app.quit());
