#!/usr/bin/env node

const { exec } = require('child_process');
const https = require('https');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const yauzl = require('yauzl');
const tar = require('tar');
const util = require('util');
const execPromise = util.promisify(exec);

const DEMO = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config.json'))).demo;
const PLAYTEST = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config.json'))).playtest;

function archiveLooksValid(archivePath, extension) {
    if (!fs.existsSync(archivePath)) return false;
    if (fs.statSync(archivePath).size < 1024 * 1024) return false;

    const fd = fs.openSync(archivePath, "r");
    const header = Buffer.alloc(4);
    fs.readSync(fd, header, 0, 4, 0);
    fs.closeSync(fd);

    if (extension === "zip") return header[0] === 0x50 && header[1] === 0x4b;
    if (extension === "tar.gz") return header[0] === 0x1f && header[1] === 0x8b;
    return false;
}

function downloadFile(url, dest, redirectsLeft = 5) {
    return new Promise((resolve, reject) => {
        https.get(url, (response) => {
            const status = response.statusCode;
            if (status >= 300 && status < 400 && response.headers.location) {
                response.resume();
                if (redirectsLeft <= 0) {
                    reject(new Error(`Too many redirects while downloading ${url}`));
                    return;
                }
                const nextUrl = new URL(response.headers.location, url).toString();
                resolve(downloadFile(nextUrl, dest, redirectsLeft - 1));
                return;
            }

            if (status !== 200) {
                response.resume();
                reject(new Error(`Failed to download ${url}: HTTP ${status}`));
                return;
            }

            const file = fs.createWriteStream(dest);
            response.pipe(file);
            file.on("finish", () => file.close(resolve));
            file.on("error", reject);
            response.on("error", reject);
        }).on("error", reject);
    });
}

function dlNwjs(platform, directory, extract=".", extension="zip") {
    const versionName = `nwjs-v0.94.0-${platform}`;
    const archiveName = `${versionName}.${extension}`;
    const cachePath = path.join(directory, ".nwcache");
    const archivePath = path.join(cachePath, archiveName);
    const extractPath = path.join(directory, extract);
    const finalPath = path.join(extractPath, versionName);

    fs.mkdirSync(cachePath, { recursive: true });

    const extractArchive = async () => {
        if (!archiveLooksValid(archivePath, extension)) {
            throw new Error(`NW.js archive is missing or invalid: ${archivePath}`);
        }

        if (extension === "zip") {
            if (process.platform === "win32") {
                console.log("Extracting with tar...");
                await fsp.mkdir(extractPath, { recursive: true });
                await execPromise(`tar -xf "${archivePath}" -C "${extractPath}"`);
            } else {
                console.log("Extracting with system unzip...");
                await execPromise(`unzip -q "${archivePath}" -d "${extractPath}"`);
            }
        } else if (extension === "tar.gz") {
            console.log("Extracting tar.gz...");
            await fsp.mkdir(extractPath, { recursive: true });
            await tar.x({
                file: archivePath,
                cwd: extractPath,
            });
        } else throw new Error(`Unsupported extension: ${extension}`);

        if (!fs.existsSync(finalPath)) {
            throw new Error(`NW.js extraction did not create ${finalPath}`);
        }
    }

    return new Promise(async (resolve, reject) => {
        if (fs.existsSync(archivePath)) {
            console.log("NW.js archive found in cache. Extracting...");
            try {
                await extractArchive();
                return resolve(finalPath);
            } catch (err) {
                console.warn("Cached archive is corrupted. Deleting and redownloading...");
                fs.unlinkSync(archivePath);
            }
        }

        const url = `https://dl.nwjs.io/v0.94.0/${archiveName}`;
        try {
            console.log("Downloading...");
            await downloadFile(url, archivePath);
            console.log("Download finished!");
            await extractArchive();
            resolve(finalPath);
        } catch (err) {
            if (fs.existsSync(archivePath)) fs.unlinkSync(archivePath);
            reject(err);
        }
    });
}

async function copyServerHostFiles(rootPath, wwwPath, nwjsPath, platform) {
    const srcDir = path.join(rootPath, 'server');
    const hostingDoc = path.join(srcDir, 'server-hosting.md');

    if (platform === 'mac') {
        await copy(hostingDoc, nwjsPath);
        const commandDest = path.join(nwjsPath, 'start-server.command');
        await copy(path.join(srcDir, 'start-server.command'), commandDest);
        if (fs.existsSync(commandDest)) await fsp.chmod(commandDest, 0o755);
        return;
    }

    if (platform === 'linux') {
        await copy(hostingDoc, nwjsPath);
        for (const name of ['start-server.sh', 'start-server.desktop']) {
            const dest = path.join(nwjsPath, name);
            await copy(path.join(srcDir, name), dest);
            if (fs.existsSync(dest)) await fsp.chmod(dest, 0o755);
        }
        return;
    }

    const destDir = path.join(wwwPath, 'server');
    await fsp.mkdir(destDir, { recursive: true });
    await copy(hostingDoc, destDir);
    await copy(path.join(srcDir, 'start-server.bat'), destDir);
}

async function copy(src, dest) {
    if (!fs.existsSync(src)) {
        console.warn(`Warning: source path does not exist: ${src}`);
        return;
    }

    const stats = fs.statSync(src);
    const isFile = stats.isFile();
    const isDir = stats.isDirectory();

    if (isDir) {
        dest = path.join(dest, path.basename(src));
    } else if (isFile && fs.existsSync(dest) && fs.statSync(dest).isDirectory()) {
        dest = path.join(dest, path.basename(src));
    }

    try {
        await fsp.cp(src, dest, { recursive: true, force: true, verbatimSymlinks: true });
        console.log(`${src} copied to ${dest} successfully.`);
    } catch (err) {
        console.error(`Failed to copy ${src} → ${dest}:`, err);
        throw err;
    }
}

function stripDebugTools(wwwPath) {
    const corePath = path.join(wwwPath, 'js', 'rpg_core.js');
    const core = fs.readFileSync(corePath, 'utf8');
    const optionCheck = /Utils\.isOptionValid = function\(name\) \{(\r?\n)/;
    if (!optionCheck.test(core)) throw new Error('Could not find Utils.isOptionValid in js/rpg_core.js');
    fs.writeFileSync(corePath, core.replace(optionCheck, (match, newline) => `${match}    if (name === 'test' || name === 'btest') return 0;${newline}`));

    const listPath = path.join(wwwPath, 'js', 'plugins.js');
    const list = fs.readFileSync(listPath, 'utf8');
    const plugins = JSON.parse(list.slice(list.indexOf('['), list.lastIndexOf(']') + 1)).filter(plugin => plugin.name !== 'Playtest');
    fs.writeFileSync(listPath, `var $plugins =\n[\n${plugins.map(plugin => JSON.stringify(plugin)).join(',\n')}\n];\n`);
    fs.rmSync(path.join(wwwPath, 'js', 'plugins', 'Playtest.js'), { force: true });

    fs.copyFileSync(path.join(__dirname, 'SRD_SuperToolsEngine.runtime.js'), path.join(wwwPath, 'js', 'plugins', 'SRD_SuperToolsEngine.js'));
    console.log('Removed debug mode and development plugins from the build.');
}

async function deployment(directory, platform) {
    try {
        // Config edits
        const path_config = path.join(directory, '..', 'config.json');
        let config = JSON.parse(fs.readFileSync(path_config));
        config['pre-commit'].minify = true; // Force all files to be mini-fied
        config.deployment.extraPath = path.join(directory, '..', '..'); // Make sure the pre-commit is being run in the right path
        fs.writeFileSync(path_config, JSON.stringify(config, null, 0));

        // Fix package.json
        if (platform !== "mac") {
            const path_package = path.join(directory, '..', '..', '..', 'package.json');
            let package = JSON.parse(fs.readFileSync(path_package));
            package.main = "www/index.html";
            package.window.icon = "www/icon/icon.png";
            fs.writeFileSync(path_package, JSON.stringify(package, null, 0));
        }

        // Run npm prune --omit=dev
        const { stdout, stderr } = await execPromise('npm prune --omit=dev', {
            cwd: platform !== "mac" ? path.join(directory, '..', '..', '..') : path.join(directory, '..'),
        });
        console.log('npm prune output:\n', stdout);
        if (stderr) console.warn('npm warnings:\n', stderr);
    } catch (err) {
        console.error(err);
        throw err;
    }
}

(async function main() {
    const args = process.argv.slice(2);
    const platform = args[0];
    
    if (!["windows", "mac", "linux"].includes(platform)) {
        console.error("Usage: node deployment.js <windows|mac|linux>");
        process.exit(1);
    }

    const rootPath = path.join(__dirname, "..", "..");
    const configPath = path.join(__dirname, '..', 'config.json');
    const config = JSON.parse(fs.readFileSync(configPath)).deployment.platforms[platform];

    if (!config) throw new Error(`Unsupported build target: ${platform}`);

    const finalPath = path.join(rootPath, "out", `${platform}${DEMO ? "-demo" : ""}${PLAYTEST ? "-playtest" : ""}`);
    if (fs.existsSync(finalPath)) {
        try {
            fs.rmSync(finalPath, { recursive: true, force: true, maxRetries: 3 });
        } catch (err) {
            console.warn(`Failed to remove ${finalPath}: ${err.message}. Attempting manual cleanup...`);
            for (const entry of fs.readdirSync(finalPath)) {
                const entryPath = path.join(finalPath, entry);
                fs.rmSync(entryPath, { recursive: true, force: true });
            }
            fs.rmdirSync(finalPath);
        }
    }

    const extractedPath = await dlNwjs(config.platform, rootPath, "out", config.extension);
    
    try {
        fs.renameSync(extractedPath, finalPath);
    } catch (err) {
        if (err.code === "EPERM") {
            console.warn("Rename failed (possibly locked). Retrying...");
            await new Promise(res => setTimeout(res, 500));
            fs.renameSync(extractedPath, finalPath);
        } else {
            throw err;
        }
    }
    const nwjsPath = finalPath;

    if (platform === "mac") {
        fs.renameSync(path.join(nwjsPath, "nwjs.app"), path.join(nwjsPath, "The Trail.app"));
        console.log("Renamed nwjs.app → The Trail.app");
        
        const plistPath = path.join(nwjsPath, "The Trail.app", "Contents", "Info.plist");
        let plistContent = fs.readFileSync(plistPath, "utf8");
        plistContent = plistContent
            .replace(/<key>CFBundleDisplayName<\/key>\s*<string>.*?<\/string>/, `<key>CFBundleDisplayName</key>\n\t<string>The Trail${DEMO ? " Demo": ""}${PLAYTEST ? " Playtest": ""}</string>`)
            .replace(/<key>CFBundleName<\/key>\s*<string>.*?<\/string>/, `<key>CFBundleName</key>\n\t<string>The Trail${DEMO ? " Demo": ""}${PLAYTEST ? " Playtest": ""}</string>`)
            .replace(/<key>CFBundleIdentifier<\/key>\s*<string>.*?<\/string>/, `<key>CFBundleIdentifier</key>\n\t<string>com.thetrailteam.thetrail${DEMO ? "demo": ""}${PLAYTEST ? "playtest": ""}</string>`);
        fs.writeFileSync(plistPath, plistContent);
        console.log("Updated Info.plist with display name, name, and identifier.");
    }

    const wwwPath = platform !== "mac" ? path.join(nwjsPath, "www") : path.join(nwjsPath, "The Trail.app", "Contents", "Resources", "app.nw");
    if (!fs.existsSync(wwwPath)) await fsp.mkdir(wwwPath, { recursive: true });
    const scriptsPath = path.join(wwwPath, "scripts");
    
    let wwwSrc, nwjsSrc;
    if (platform !== "mac") {
        wwwSrc = ['audio', 'data', 'fonts', 'icon', 'img', 'js', 'lib', 'scripts', 'greenworks.js', 'index.html'];
        nwjsSrc = ['node_modules', 'CHANGELOG.md', 'package.json', 'package-lock.json'];
    } else {
        wwwSrc = ['audio', 'data', 'fonts', 'icon', 'img', 'js', 'lib', 'node_modules', 'scripts', 'greenworks.js', 'index.html', 'package.json', 'package-lock.json'];
        nwjsSrc = ['CHANGELOG.md'];
    }

    for (const src of wwwSrc) {
        await copy(path.join(rootPath, src), wwwPath);
    }

    for (const src of nwjsSrc) {
        await copy(path.join(rootPath, src), nwjsPath);
    }

    await copyServerHostFiles(rootPath, wwwPath, nwjsPath, platform);

    if (config.execFile) await copy(path.join(__dirname, config.execFile), nwjsPath);

    const extraPath = path.join(nwjsPath, config.extraPath);
    for (const extra of config.extraFiles) {
        await copy(path.join(__dirname, extra), extraPath);
    }

    stripDebugTools(wwwPath);
    await deployment(path.join(scriptsPath, "deployment"), platform);
    await execPromise(`"${process.execPath}" pre-commit.js`, {
        cwd: scriptsPath,
    });

    // npm prune recreates node_modules/.bin. Those CLI shims are unused at runtime
    // and become Steam install failures when they are stored as symlinks.
    const nodeModulesPath = platform !== "mac"
        ? path.join(nwjsPath, "node_modules")
        : path.join(wwwPath, "node_modules");
    fs.rmSync(path.join(nodeModulesPath, ".bin"), { recursive: true, force: true });

    fs.rmSync(scriptsPath, { recursive: true, force: true });
    if (config.nwBinary) fs.rmSync(path.join(nwjsPath, config.nwBinary), { force: true });

    console.log(`${platform.toUpperCase()} build completed.`);
})();
