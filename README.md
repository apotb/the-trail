# ‼️ RUN `NPM INSTALL` AFTER CLONING
This is necessary whether or not you are using RPG Maker MV.

# 📄 .env File
Create this file in the root of the directory:
```
STEAM_USERNAME=
MAC_HOST=
```

# 🛠️ How To Self-Compile
Refer to the [instructions](https://github.com/the-trail-team/the-trail/blob/master/CONTRIBUTING.md#compiling-the-game) for your platform located in `CONTRIBUTING.md`.

# 📜 Quest Editor
The local quest editor needs [Node.js](https://nodejs.org/). From the repo root, run:

```
tools\quest-editor\start.bat
```

That starts a local server and opens `http://127.0.0.1:8765`. If the editor is already running on that port, the script just opens the browser.

You can also start it yourself:

```
node tools\quest-editor\server.js
```

Then open `http://127.0.0.1:8765`.
