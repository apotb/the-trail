const fs = require('fs')
const path = require('path')
const { execFileSync } = require('child_process')

function isGitName(name) {
    const base = path.basename(String(name || '')).toLowerCase()
    return base === 'git' || base === 'git.exe'
}

function pidExists(pid) {
    try {
        process.kill(pid, 0)
        return true
    } catch (err) {
        return err.code === 'EPERM'
    }
}

function processMap() {
    if (process.platform === 'win32') return windowsProcessMap()
    return unixProcessMap()
}

function windowsProcessMap() {
    try {
        return parseProcessRows(execFileSync('wmic', ['process', 'get', 'ProcessId,ParentProcessId,Name', '/format:csv'], {
            encoding: 'utf8',
            windowsHide: true,
            timeout: 5000
        }), 'wmic')
    } catch (err) {
        return parseProcessRows(execFileSync('powershell.exe', [
            '-NoProfile',
            '-Command',
            'Get-CimInstance Win32_Process | ForEach-Object { "{0},{1},{2}" -f $_.ProcessId, $_.ParentProcessId, $_.Name }'
        ], {
            encoding: 'utf8',
            windowsHide: true,
            timeout: 8000
        }), 'csv')
    }
}

function unixProcessMap() {
    return parseProcessRows(execFileSync('ps', ['-ax', '-o', 'pid=,ppid=,comm='], {
        encoding: 'utf8',
        timeout: 5000
    }), 'ps')
}

function parseProcessRows(output, format) {
    const map = new Map()
    String(output || '').split(/\r?\n/).forEach(line => {
        const trimmed = line.trim()
        if (!trimmed) return
        if (format === 'wmic') {
            const parts = trimmed.split(',')
            if (parts.length < 4 || parts[parts.length - 1] === 'ProcessId') return
            const pid = Number(parts[parts.length - 1])
            const ppid = Number(parts[parts.length - 2])
            const name = parts[parts.length - 3]
            if (pid) map.set(pid, { ppid: ppid, name: name })
            return
        }
        if (format === 'csv') {
            const parts = trimmed.split(',')
            if (parts.length < 3) return
            const pid = Number(parts[0])
            const ppid = Number(parts[1])
            const name = parts.slice(2).join(',')
            if (pid) map.set(pid, { ppid: ppid, name: name })
            return
        }
        const match = trimmed.match(/^(\d+)\s+(\d+)\s+(.*)$/)
        if (!match) return
        map.set(Number(match[1]), { ppid: Number(match[2]), name: match[3] })
    })
    return map
}

function findGitPids(startPid) {
    const map = processMap()
    const pids = []
    let pid = Number(startPid || process.ppid)
    for (let i = 0; i < 16 && pid; i++) {
        const info = map.get(pid)
        if (!info) break
        if (isGitName(info.name)) pids.push(pid)
        pid = info.ppid
    }
    return pids
}

function waitForGit(pids, callback) {
    const started = Date.now()
    const timer = setInterval(function () {
        const alive = pids.some(pidExists)
        if (!alive || Date.now() - started > 30 * 60 * 1000) {
            clearInterval(timer)
            setTimeout(callback, 50)
        }
    }, 50)
}

function main() {
    const file = process.argv[2]
    const pids = process.argv.slice(3).map(Number).filter(Boolean)
    let text = ''
    try {
        text = fs.readFileSync(file, 'utf8')
    } catch (err) {
        return
    }
    try { fs.unlinkSync(file) } catch (err) {}

    const print = function () {
        process.stdout.write(text)
    }

    if (!pids.length) {
        setTimeout(print, 400)
        return
    }
    waitForGit(pids, print)
}

if (require.main === module) main()

module.exports = { findGitPids }
